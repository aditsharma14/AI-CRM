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
