// The SSRF guard (src/utils/ssrf.js): what a webhook URL may point at, checked when it is saved and again when the
// connection is made. Addresses are parsed with node:net; the resolver is injected, so no test touches DNS.
import { describe, expect, it } from 'vitest'

import { assertNotPrivateLiteral, assertPublicUrl, classifyAddress, guardedLookup } from '../src/utils/ssrf.js'

/** @param {Record<string, string[]>} table */
const resolverOf = (table) => async (host) => {
  if (!table[host]) throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
  return table[host]
}

const BLOCKED = [
  ['::1', 'IPv6 loopback'],
  ['fc00::1', 'IPv6 unique local (fc00::/7)'],
  ['fd12:3456:789a::1', 'IPv6 unique local (fc00::/7)'],
  ['fe80::1', 'IPv6 link-local (fe80::/10)'],
  ['febf::1', 'IPv6 link-local (fe80::/10)'],
  ['::ffff:127.0.0.1', 'IPv4-mapped loopback'],
  ['::ffff:7f00:1', 'IPv4-mapped loopback, hex form'],
  ['::127.0.0.1', 'IPv4-compatible loopback'],
  ['64:ff9b::7f00:1', 'NAT64 to loopback'],
  ['2002:7f00:1::1', '6to4 of loopback'],
  ['::', 'unspecified'],
  ['0.0.0.0', 'this network'],
  ['100.64.0.1', 'carrier-grade NAT (100.64.0.0/10)'],
  ['100.127.255.255', 'carrier-grade NAT (100.64.0.0/10)'],
  ['100.100.100.200', 'Alibaba metadata, inside 100.64.0.0/10'],
  ['169.254.169.254', 'cloud metadata (link-local)'],
  ['127.0.0.1', 'loopback'],
  ['127.255.255.254', 'loopback'],
  ['10.1.2.3', 'private'],
  ['172.16.0.1', 'private'],
  ['172.31.255.255', 'private'],
  ['192.168.0.1', 'private'],
  ['224.0.0.1', 'multicast'],
  ['255.255.255.255', 'broadcast'],
  // Forms the OS resolver would turn into 127.0.0.1: an address that is not in dotted-quad form is still an address.
  ['2130706433', 'decimal 127.0.0.1'],
  ['0177.0.0.1', 'octal 127.0.0.1'],
  ['0x7f000001', 'hex 127.0.0.1'],
  ['0x7f.1', 'short hex form'],
]

const PUBLIC = [
  '8.8.8.8',
  '1.1.1.1',
  '100.63.255.255',
  '100.128.0.1',
  '172.15.255.255',
  '172.32.0.1',
  '2606:4700:4700::1111',
  '::ffff:8.8.8.8',
]

describe('classifyAddress', () => {
  it.each(BLOCKED)('blocks %s (%s)', (address) => {
    expect(classifyAddress(address)).toEqual(expect.any(String))
  })

  it.each(PUBLIC)('allows the public address %s', (address) => {
    expect(classifyAddress(address)).toBeNull()
  })

  it('blocks what is not an address at all: the guard fails closed', () => {
    expect(classifyAddress('not-an-ip')).toEqual(expect.any(String))
    expect(classifyAddress('')).toEqual(expect.any(String))
    expect(classifyAddress('1.2.3.4.5')).toEqual(expect.any(String))
  })
})

describe('assertPublicUrl (at save)', () => {
  const resolve = resolverOf({
    'hooks.example.com': ['93.184.216.34'],
    'rebind.example.com': ['93.184.216.34', '10.0.0.5'],
    'internal.example.com': ['192.168.1.20'],
    'metadata.google.internal': ['169.254.169.254'],
  })
  const opts = { production: true, resolve }

  it('accepts an https URL that resolves to public addresses only', async () => {
    await expect(assertPublicUrl('https://hooks.example.com/in', opts)).resolves.toBeUndefined()
  })

  it.each([
    'https://[::1]/',
    'https://[fc00::1]/',
    'https://[fe80::1]/',
    'https://[::ffff:127.0.0.1]/',
    'https://0.0.0.0/',
    'https://100.64.0.1/',
    'https://2130706433/',
    'https://0177.0.0.1/',
    'https://0x7f000001/',
    'https://169.254.169.254/latest/meta-data/',
    'https://metadata.google.internal/computeMetadata/v1/',
    'https://localhost/',
    'https://app.localhost/',
  ])('rejects %s', async (url) => {
    await expect(assertPublicUrl(url, opts)).rejects.toMatchObject({ status: 400, code: 'UNSAFE_URL' })
  })

  it('rejects a name that resolves to a private address, and one that resolves to a mix', async () => {
    await expect(assertPublicUrl('https://internal.example.com/', opts)).rejects.toMatchObject({ code: 'UNSAFE_URL' })
    await expect(assertPublicUrl('https://rebind.example.com/', opts)).rejects.toMatchObject({ code: 'UNSAFE_URL' })
  })

  it('rejects a name that does not resolve', async () => {
    await expect(assertPublicUrl('https://nowhere.example.com/', opts)).rejects.toMatchObject({ code: 'UNSAFE_URL' })
  })

  it('production allows https only; elsewhere http is fine', async () => {
    await expect(assertPublicUrl('http://hooks.example.com/', opts)).rejects.toMatchObject({ code: 'UNSAFE_URL' })
    await expect(assertPublicUrl('http://hooks.example.com/', { ...opts, production: false })).resolves.toBeUndefined()
    await expect(assertPublicUrl('ftp://hooks.example.com/', { ...opts, production: false })).rejects.toMatchObject({
      code: 'UNSAFE_URL',
    })
  })

  it('rejects credentials in the URL and a URL that does not parse', async () => {
    await expect(assertPublicUrl('https://user:pw@hooks.example.com/', opts)).rejects.toMatchObject({
      code: 'UNSAFE_URL',
    })
    await expect(assertPublicUrl('not a url', opts)).rejects.toMatchObject({ code: 'UNSAFE_URL' })
  })

  it('allowPrivate (development only) lets a loopback receiver through', async () => {
    await expect(
      assertPublicUrl('http://127.0.0.1:9999/', { production: false, resolve, allowPrivate: true }),
    ).resolves.toBeUndefined()
  })
})

describe('guardedLookup (at connect)', () => {
  /** @param {ReturnType<typeof guardedLookup>} lookup @param {string} host @param {object} [options] */
  const run = (lookup, host, options = {}) =>
    new Promise((resolve) => lookup(host, options, (err, address, family) => resolve({ err, address, family })))

  it('hands the connection a public address', async () => {
    const lookup = guardedLookup({ resolve: resolverOf({ 'hooks.example.com': ['93.184.216.34'] }) })
    expect(await run(lookup, 'hooks.example.com')).toMatchObject({ err: null, address: '93.184.216.34', family: 4 })
  })

  it('with the system resolver, a name that resolves to loopback is refused', async () => {
    const { err } = await run(guardedLookup(), 'localhost')
    expect(err).toMatchObject({ code: 'UNSAFE_URL' })
  })

  it('returns every address when asked for all of them', async () => {
    const lookup = guardedLookup({ resolve: resolverOf({ 'hooks.example.com': ['93.184.216.34', '2606:4700::1'] }) })
    const { address } = await run(lookup, 'hooks.example.com', { all: true })
    expect(address).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:4700::1', family: 6 },
    ])
  })

  it('refuses a name that now resolves to a private address, even if it did not when the URL was saved', async () => {
    let calls = 0
    const resolve = async () => (++calls === 1 ? ['93.184.216.34'] : ['127.0.0.1'])
    await assertPublicUrl('https://rebind.example.com/', { production: true, resolve })
    const { err } = await run(guardedLookup({ resolve }), 'rebind.example.com')
    expect(err).toMatchObject({ code: 'UNSAFE_URL' })
  })

  it.each(BLOCKED.slice(0, 12))('refuses a resolver answer of %s', async (address) => {
    const { err } = await run(guardedLookup({ resolve: async () => [address] }), 'x.example.com')
    expect(err).toMatchObject({ code: 'UNSAFE_URL' })
  })

  it('refuses a literal IP host before any resolution, and the metadata name', async () => {
    const lookup = guardedLookup({ resolve: async () => ['93.184.216.34'] })
    expect((await run(lookup, '169.254.169.254')).err).toMatchObject({ code: 'UNSAFE_URL' })
    expect((await run(lookup, 'metadata.google.internal')).err).toMatchObject({ code: 'UNSAFE_URL' })
  })
})

describe('assertNotPrivateLiteral (at connect, for hosts that are already addresses)', () => {
  // node:net does not call lookup for these, so guardedLookup alone would let them through.
  it.each([
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://169.254.169.254/',
    'https://2130706433/',
    'https://0x7f000001/',
    'https://[::ffff:127.0.0.1]/',
  ])('refuses %s', (url) => {
    expect(() => assertNotPrivateLiteral(url)).toThrow(expect.objectContaining({ code: 'UNSAFE_URL' }))
  })

  it("lets a public literal and a name through (names are the lookup guard's job)", () => {
    expect(() => assertNotPrivateLiteral('https://93.184.216.34/')).not.toThrow()
    expect(() => assertNotPrivateLiteral('https://hooks.example.com/')).not.toThrow()
  })
})

// Written after a Stryker run (docs/testing.md): the exact rule for every range, its edges, and the odd address forms.
describe('classifyAddress, range by range', () => {
  const ip = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.')
  const base = (s) => s.split('.').reduce((acc, p) => acc * 256 + Number(p), 0)
  // An independent copy of the table in ssrf.js: the test is the oracle, so a changed prefix or reason shows up.
  const RANGES = [
    ['0.0.0.0', 8, 'this network'],
    ['10.0.0.0', 8, 'private (10.0.0.0/8)'],
    ['100.64.0.0', 10, 'carrier-grade NAT (100.64.0.0/10)'],
    ['127.0.0.0', 8, 'loopback'],
    ['169.254.0.0', 16, 'link-local and cloud metadata (169.254.0.0/16)'],
    ['172.16.0.0', 12, 'private (172.16.0.0/12)'],
    ['192.0.0.0', 24, 'IETF protocol assignments'],
    ['192.0.2.0', 24, 'documentation'],
    ['192.168.0.0', 16, 'private (192.168.0.0/16)'],
    ['198.18.0.0', 15, 'benchmarking'],
    ['198.51.100.0', 24, 'documentation'],
    ['203.0.113.0', 24, 'documentation'],
    ['224.0.0.0', 4, 'multicast'],
    ['240.0.0.0', 4, 'reserved and broadcast'],
  ]

  it.each(RANGES)('%s/%i: first and last address blocked with its reason, the neighbours not', (start, prefix, why) => {
    const first = base(start)
    const last = first + 2 ** (32 - prefix) - 1
    expect(classifyAddress(ip(first))).toBe(why)
    expect(classifyAddress(ip(last))).toBe(why)
    const before = first - 1
    // the address below may belong to the previous block; it must not carry THIS block's reason
    if (before >= 0) expect(classifyAddress(ip(before))).not.toBe(why)
    if (last + 1 <= 0xffffffff) expect(classifyAddress(ip(last + 1))).not.toBe(why)
  })

  it.each([
    ['::', 'unspecified address'],
    ['::1', 'loopback'],
    ['fc00::1', 'unique local (fc00::/7)'],
    ['fdff::1', 'unique local (fc00::/7)'],
    ['fe80::1', 'link-local (fe80::/10)'],
    ['febf:ffff::1', 'link-local (fe80::/10)'],
    ['fec0::1', 'site-local (fec0::/10)'],
    ['feff::1', 'site-local (fec0::/10)'],
    ['ff02::1', 'multicast'],
    ['2001:db8::1', 'documentation'],
    ['2001:0:1::1', 'Teredo'],
  ])('%s is %s', (address, why) => {
    expect(classifyAddress(address)).toBe(why)
  })

  it.each(['2001:db9::1', '2001:1::1', '2a00:1450::1', 'fbff::1', 'fe00::1', '1::'])(
    'does not block the unrelated IPv6 address %s',
    (address) => {
      expect(classifyAddress(address)).toBeNull()
    },
  )

  it('judges an IPv4 address carried in IPv6 as the IPv4 address it is, in every form', () => {
    expect(classifyAddress('::ffff:8.8.8.8')).toBeNull()
    expect(classifyAddress('::ffff:10.0.0.1')).toBe('private (10.0.0.0/8)')
    expect(classifyAddress('::ffff:a00:1')).toBe('private (10.0.0.0/8)')
    expect(classifyAddress('64:ff9b::808:808')).toBeNull()
    expect(classifyAddress('64:ff9b::a00:1')).toBe('private (10.0.0.0/8)')
    expect(classifyAddress('2002:808:808::1')).toBeNull()
    expect(classifyAddress('2002:a00:1::1')).toBe('private (10.0.0.0/8)')
    expect(classifyAddress('::808:808')).toBe('IPv4-compatible address')
    expect(classifyAddress('::a00:1')).toBe('private (10.0.0.0/8)')
  })

  it.each([
    ['0x7f.0.0.1', 'loopback'],
    ['0X7F000001', 'loopback'],
    ['017700000001', 'loopback'],
    ['127.1', 'loopback'],
    ['127.0.1', 'loopback'],
    ['10.1', 'private (10.0.0.0/8)'],
    ['0xa000001', 'private (10.0.0.0/8)'],
    ['3232235521', 'private (192.168.0.0/16)'],
    ['134744072', null], // 8.8.8.8 as one decimal number
    ['8.526344', null], // 8.8.8.8 as a.b
    ['8.8.2056', null], // 8.8.8.8 as a.b.c
  ])('%s -> %s', (address, why) => {
    if (why === null) expect(classifyAddress(address)).toBeNull()
    else expect(classifyAddress(address)).toBe(why)
  })

  it.each([
    '1.2.3.256',
    '256.1.1.1',
    '1.2.3.4.5',
    '1.2.3.',
    '0xzz',
    '08.1.1.1',
    '4294967296',
    '1.2.65536',
    '-1',
    '1..2',
  ])('a malformed or out-of-range form %s fails closed', (address) => {
    expect(classifyAddress(address)).toEqual(expect.any(String))
  })

  it('fails closed on malformed IPv6 too', () => {
    for (const address of ['1::2::3', '1:2:3:4:5:6:7:8:9', '::g', '1:2:3:4:5:6:7', '[::1]']) {
      expect(classifyAddress(address)).toEqual(expect.any(String))
    }
  })
})

// Mutation run, second pass: IPv6 internals, the name rules, the messages and the connect-time callbacks.
describe('classifyAddress, IPv6 details', () => {
  it.each([
    ['::ffff:0.0.0.1', 'this network'], // dotted tail, only the last byte set
    ['::ffff:1.2.3.4', null],
    ['::ffff:192.168.1.1', 'private (192.168.0.0/16)'],
    ['::ffff:0:1', 'this network'], // hex tail
    ['::ffff:c0a8:101', 'private (192.168.0.0/16)'],
    ['::FFFF:7F00:1', 'loopback'], // upper case
    ['::1%eth0', 'loopback'], // a zone id is not part of the address
    ['fe80::1%lo0', 'link-local (fe80::/10)'],
    ['1:2:3:4:5:6:7:8', null],
    ['1:2:3:4:5:6:7::', null],
    ['::2:3:4:5:6:7:8', null],
    ['1::8', null],
    ['0:0:0:0:0:0:0:1', 'loopback'],
    ['0:0:0:0:0:0:0:0', 'unspecified address'],
    // not IPv4-mapped (the 0xffff marker is missing or misplaced): judged as plain IPv6, so public
    ['::fffe:7f00:1', null],
    ['0:0:0:0:1:ffff:7f00:1', null],
    ['::1:ffff:7f00:1', null],
    // NAT64 64:ff9b::/96 only with every other group zero
    ['64:ff9b::7f00:1', 'loopback'],
    ['64:ff9b::a00:1', 'private (10.0.0.0/8)'],
    // RFC 8215 local-use NAT64, 64:ff9b:1::/48 (audit R2): blocked whatever it carries; the next /48 is not
    ['64:ff9b:1::7f00:1', 'local-use NAT64 (64:ff9b:1::/48)'],
    ['64:ff9b:1::a9fe:a9fe', 'local-use NAT64 (64:ff9b:1::/48)'],
    ['64:ff9b:1:ffff:ffff:ffff:ffff:ffff', 'local-use NAT64 (64:ff9b:1::/48)'],
    ['64:ff9b:2::7f00:1', null],
    ['64:ff9b:0:1::7f00:1', null],
    // each byte of the /48 matters: one off in any of them is not local-use NAT64
    ['65:ff9b:1::7f00:1', null],
    ['64:fe9b:1::7f00:1', null],
    ['64:ff9c:1::7f00:1', null],
    ['64:ff9b:101::7f00:1', null],
    // RFC 2765 SIIT, ::ffff:0:0:0/96 (audit R2): blocked whatever it carries; a nearby prefix is not
    ['::ffff:0:7f00:1', 'IPv4-translated (::ffff:0:0:0/96)'],
    ['::ffff:0:a9fe:a9fe', 'IPv4-translated (::ffff:0:0:0/96)'],
    ['::ffff:0:808:808', 'IPv4-translated (::ffff:0:0:0/96)'],
    ['::ffff:1:7f00:1', null],
    ['0:0:0:1:ffff:0:7f00:1', null],
    ['::fffe:0:7f00:1', null],
    ['::feff:0:7f00:1', null],
    ['::ffff:100:7f00:1', null],
    ['64:ff9a::7f00:1', null],
    ['63:ff9b::7f00:1', null],
    ['64:ff9b::1:0:7f00:1', null],
    ['1:ff9b::7f00:1', null],
    ['164:ff9b::7f00:1', null],
    ['64:fe9b::7f00:1', null],
    // documentation 2001:db8::/32 and Teredo 2001::/32 need all four bytes
    // Never routed on the internet (audit R3-14): discard-only 100::/64, benchmarking 2001:2::/48, ORCHID 2001:10::/28.
    ['100::1', 'discard-only (100::/64)'],
    ['100:0:0:0:ffff:ffff:ffff:ffff', 'discard-only (100::/64)'],
    ['100:0:0:1::1', null],
    ['101::1', null],
    ['2001:2::1', 'benchmarking (2001:2::/48)'],
    ['2001:2:0:ffff::1', 'benchmarking (2001:2::/48)'],
    ['2001:2:1::1', null],
    ['2001:3::1', null],
    ['2001:10::1', 'ORCHID (2001:10::/28)'],
    ['2001:1f::1', 'ORCHID (2001:10::/28)'],
    ['2001:20::1', null],
    // one byte off in each condition of the rules above (the weekly mutation run's survivors): none of these is reserved
    ['2101:2::1', null],
    ['2000:2::1', null],
    ['2001:102::1', null],
    ['2001:2:100::1', null],
    ['2101:10::1', null],
    ['2000:10::1', null],
    ['2001:110::1', null],
    ['2101:0:1::1', null],
    ['2000:0:1::1', null],
    ['2001:100:1::1', null],
    ['164:ff9b:1::7f00:1', null],
    ['::ff:7f00:1', null],
    ['::ff00:7f00:1', null],
    ['1::ffff:7f00:1', null],
    ['1::1', null],
    ['7e80::1', null],
    ['::2', 'this network'],
    ['2001:db8::1', 'documentation'],
    ['2003:db8::1', null],
    ['2001:1b8::1', null],
    ['2001:db9::1', null],
    ['2101:db8::1', null],
    ['2001:0:1::1', 'Teredo'],
    ['2003:0:1::1', null],
    ['2001:1:0::1', null],
    ['2001:0:1::1%x', 'Teredo'],
    // link-local needs fe80::/10, site-local fec0::/10
    ['fe80::1', 'link-local (fe80::/10)'],
    ['fe40::1', null],
    ['fec0::1', 'site-local (fec0::/10)'],
    ['fe00::1', null],
    ['ff02::1', 'multicast'],
    ['fb00::1', null],
    ['fc00::1', 'unique local (fc00::/7)'],
    ['fe00::', null],
  ])('%s -> %s', (address, why) => {
    if (why === null) expect(classifyAddress(address)).toBeNull()
    else expect(classifyAddress(address)).toBe(why)
  })

  it('not an address at all says so', () => {
    expect(classifyAddress('example.com')).toBe('not an IP address')
    expect(classifyAddress('::ffff:1.2.3')).toBe('not an IP address') // a bad dotted tail
  })
})

describe('the name rules', () => {
  const opts = { production: true, resolve: resolverOf({ 'good.example.com': ['93.184.216.34'] }) }
  const message = (url) =>
    assertPublicUrl(url, opts).then(
      () => 'allowed',
      (e) => e.message,
    )

  it.each([
    'localhost',
    'LOCALHOST',
    'localhost.',
    'metadata',
    'metadata.google.internal',
    'instance-data',
    'a.localhost',
    'svc.internal',
    'printer.local',
    'host.localdomain',
    'router.home.arpa',
    'A.B.INTERNAL.',
  ])('%s is an internal name', async (host) => {
    expect(await message(`https://${host}/`)).toBe(`The host ${host.toLowerCase()} is not allowed (internal name).`)
  })

  it('a name that only contains a blocked word is fine', async () => {
    const resolve = resolverOf({
      'localhost-fan.example.com': ['93.184.216.34'],
      'notlocal.com': ['93.184.216.34'],
      'internal.example.com': ['93.184.216.34'],
      'metadata.example.com': ['93.184.216.34'],
    })
    for (const host of Object.keys({
      'localhost-fan.example.com': 1,
      'notlocal.com': 1,
      'internal.example.com': 1,
      'metadata.example.com': 1,
    })) {
      await expect(assertPublicUrl(`https://${host}/`, { production: true, resolve })).resolves.toBeUndefined()
    }
  })

  it('says why, in words', async () => {
    expect(await message('not a url')).toBe('The URL is not valid.')
    expect(await message('http://good.example.com/')).toBe('Only https URLs are allowed.')
    expect(await message('ftp://good.example.com/')).toBe('Only https URLs are allowed.')
    expect(
      await assertPublicUrl('ftp://good.example.com/', { ...opts, production: false }).catch((e) => e.message),
    ).toBe('Only http and https URLs are allowed.')
    expect(await message('https://u:p@good.example.com/')).toBe('The URL must not contain a user name or password.')
    expect(await message('https://u@good.example.com/')).toBe('The URL must not contain a user name or password.')
    expect(await message('https://:p@good.example.com/')).toBe('The URL must not contain a user name or password.')
    expect(await message('https://[::1]/')).toBe('The address ::1 is not allowed (loopback).')
    expect(await message('https://10.1.2.3/')).toBe('The address 10.1.2.3 is not allowed (private (10.0.0.0/8)).')
    expect(await message('https://nowhere.example.com/')).toBe('The host nowhere.example.com could not be resolved.')
    const resolve = resolverOf({ 'empty.example.com': [], 'mixed.example.com': ['93.184.216.34', '192.168.0.9'] })
    expect(
      await assertPublicUrl('https://empty.example.com/', { production: true, resolve }).catch((e) => e.message),
    ).toBe('The host empty.example.com did not resolve to an address.')
    expect(
      await assertPublicUrl('https://mixed.example.com/', { production: true, resolve }).catch((e) => e.message),
    ).toBe('The host mixed.example.com resolves to a private (192.168.0.0/16) address, which is not allowed.')
    expect(await message('https://good.example.com/')).toBe('allowed')
  })

  it('every error is a 400 UNSAFE_URL', async () => {
    await expect(assertPublicUrl('https://localhost/', opts)).rejects.toMatchObject({ status: 400, code: 'UNSAFE_URL' })
  })
})

describe('guardedLookup, at connect', () => {
  const run = (lookup, host, options = {}) =>
    new Promise((resolve) => lookup(host, options, (err, address, family) => resolve({ err, address, family })))
  const lookup = guardedLookup({
    resolve: resolverOf({
      'v4.example.com': ['93.184.216.34'],
      'v6.example.com': ['2606:4700::1111'],
      'two.example.com': ['93.184.216.34', '1.1.1.1'],
      'empty.example.com': [],
    }),
  })

  it('hands back one address and its family, or all of them', async () => {
    expect(await run(lookup, 'v4.example.com')).toEqual({ err: null, address: '93.184.216.34', family: 4 })
    expect(await run(lookup, 'v6.example.com')).toEqual({ err: null, address: '2606:4700::1111', family: 6 })
    const all = await run(lookup, 'two.example.com', { all: true })
    expect(all.address).toEqual([
      { address: '93.184.216.34', family: 4 },
      { address: '1.1.1.1', family: 4 },
    ])
  })

  it('refuses a private answer, an empty answer, and every number form of a private address', async () => {
    for (const host of [
      'localhost',
      '127.0.0.1',
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '0x7f.1',
      '127.1',
      '[::1]',
      '::1',
      '10.0.0.1',
    ]) {
      expect((await run(lookup, host)).err, host).toMatchObject({ code: 'UNSAFE_URL' })
    }
    expect((await run(lookup, 'empty.example.com')).err).toMatchObject({
      message: expect.stringContaining('did not resolve'),
    })
  })

  it('treats a host with a numeric look but a letter in it as a name (resolved, not parsed)', async () => {
    for (const host of ['1.2.3.4x', '0xg.1', '0x.1', '1..2', '.1', '1.', '1.0x']) {
      const res = await run(lookup, host)
      expect(res.err, host).toMatchObject({ message: `The host ${host} could not be resolved.` })
    }
  })

  it('a short number is an address too (0.0.0.n), not a name to resolve', async () => {
    for (const host of ['0', '1', '12', '0x1', '0xff']) {
      const res = await run(lookup, host)
      expect(res.err, host).toMatchObject({ code: 'UNSAFE_URL', message: expect.stringContaining('this network') })
    }
  })

  it('a public number form is allowed as the address it means', async () => {
    expect((await run(lookup, '134744072')).err).toBeNull()
    expect((await run(lookup, '0x08.0x08.0x08.0x08')).err).toBeNull()
  })
})

describe('assertNotPrivateLiteral', () => {
  it('judges a literal host, brackets included, and leaves names to the lookup', () => {
    expect(() => assertNotPrivateLiteral('https://[::1]/')).toThrow('The address ::1 is not allowed (loopback).')
    expect(() => assertNotPrivateLiteral('https://127.0.0.1/')).toThrow(
      'The address 127.0.0.1 is not allowed (loopback).',
    )
    expect(() => assertNotPrivateLiteral('https://[2606:4700::1111]/')).not.toThrow()
    expect(() => assertNotPrivateLiteral('https://8.8.8.8/')).not.toThrow()
    expect(() => assertNotPrivateLiteral('https://localhost/')).not.toThrow()
  })
})
