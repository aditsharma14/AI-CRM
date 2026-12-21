// @ts-check
// The SSRF guard for outgoing webhooks: which addresses a URL may point at. Used twice, on purpose: assertPublicUrl
// when an endpoint is saved (a fast, kind error) and guardedLookup when the connection is made (the one that counts: a
// name can resolve to something else between the two, and the address checked is the address connected to). Addresses are parsed, never matched with a pattern.
import { lookup as dnsLookup } from 'node:dns/promises'
import { isIP } from 'node:net'

import { badRequest } from './http.js'

/** @typedef {(hostname: string) => Promise<string[]>} Resolver */

/** @type {Resolver} */
const systemResolver = async (hostname) =>
  (await dnsLookup(hostname, { all: true, verbatim: true })).map((a) => a.address)

/**
 * @param {string} message
 * @returns {import('./http.js').AppError}
 */
function unsafe(message) {
  return badRequest(message, 'UNSAFE_URL')
}

/**
 * @param {string} part
 * @param {number} radix
 * @returns {boolean} Every character is a digit of that radix (and there is at least one).
 */
function isDigits(part, radix) {
  if (!part) return false
  for (const ch of part.toLowerCase()) {
    const v = parseInt(ch, 16)
    if (Number.isNaN(v) || v >= radix) return false
  }
  return true
}

/**
 * IPv4 as inet_aton reads it: 1 to 4 parts, each decimal, octal (leading 0) or hex (0x), the last part filling the
 * remaining bytes. That is how "2130706433", "0177.0.0.1" and "0x7f000001" all mean 127.0.0.1.
 * @param {string} text
 * @returns {number[] | null} Four bytes, or null when it is not an IPv4 address in any of those forms.
 */
function parseIPv4(text) {
  const parts = text.split('.')
  if (parts.length < 1 || parts.length > 4) return null
  /** @type {number[]} */
  const values = []
  for (const part of parts) {
    let radix = 10
    let digits = part
    if (part.length > 1 && part.toLowerCase().startsWith('0x')) {
      radix = 16
      digits = part.slice(2)
    } else if (part.length > 1 && part.startsWith('0')) {
      radix = 8
      digits = part.slice(1)
    }
    if (!isDigits(digits, radix)) return null
    values.push(parseInt(digits, radix))
  }
  const last = /** @type {number} */ (values.pop())
  if (values.some((v) => v > 255) || last >= 256 ** (4 - values.length)) return null
  const bytes = [...values]
  for (let i = 4 - values.length - 1; i >= 0; i--) bytes.push(Math.floor(last / 256 ** i) % 256)
  return bytes
}

/**
 * @param {string} text An IPv6 address, with an optional zone and an optional dotted IPv4 tail.
 * @returns {number[] | null} Sixteen bytes.
 */
function parseIPv6(text) {
  const bare = text.split('%')[0] ?? ''
  if (isIP(bare) !== 6) return null
  let head = bare
  if (bare.includes('.')) {
    const cut = bare.lastIndexOf(':')
    const v4 = parseIPv4(bare.slice(cut + 1))
    if (!v4) return null
    head =
      bare.slice(0, cut + 1) +
      ((v4[0] ?? 0) * 256 + (v4[1] ?? 0)).toString(16) +
      ':' +
      ((v4[2] ?? 0) * 256 + (v4[3] ?? 0)).toString(16)
  }
  const [left = '', right, extra] = head.split('::')
  if (extra !== undefined) return null
  const groups = (/** @type {string} */ s) => (s === '' ? [] : s.split(':').map((g) => parseInt(g, 16)))
  const a = groups(left)
  const tail = right === undefined ? [] : groups(right)
  const fill = right === undefined ? [] : new Array(8 - a.length - tail.length).fill(0)
  const all = [...a, ...fill, ...tail]
  if (all.length !== 8) return null
  return all.flatMap((g) => [g >> 8, g & 255])
}

/** @returns {[number[], number, string][]} [first address, prefix length, why]; built per call so the mutation tests can switch it. */
function v4Blocks() {
  return [
    [[0, 0, 0, 0], 8, 'this network'],
    [[10, 0, 0, 0], 8, 'private (10.0.0.0/8)'],
    [[100, 64, 0, 0], 10, 'carrier-grade NAT (100.64.0.0/10)'],
    [[127, 0, 0, 0], 8, 'loopback'],
    [[169, 254, 0, 0], 16, 'link-local and cloud metadata (169.254.0.0/16)'],
    [[172, 16, 0, 0], 12, 'private (172.16.0.0/12)'],
    [[192, 0, 0, 0], 24, 'IETF protocol assignments'],
    [[192, 0, 2, 0], 24, 'documentation'],
    [[192, 168, 0, 0], 16, 'private (192.168.0.0/16)'],
    [[198, 18, 0, 0], 15, 'benchmarking'],
    [[198, 51, 100, 0], 24, 'documentation'],
    [[203, 0, 113, 0], 24, 'documentation'],
    [[224, 0, 0, 0], 4, 'multicast'],
    [[240, 0, 0, 0], 4, 'reserved and broadcast'],
  ]
}

/**
 * @param {number[]} bytes
 * @returns {string | null}
 */
function classifyV4(bytes) {
  const n = (/** @type {number[]} */ b) =>
    (b[0] ?? 0) * 256 ** 3 + (b[1] ?? 0) * 256 ** 2 + (b[2] ?? 0) * 256 + (b[3] ?? 0)
  const value = n(bytes)
  for (const [base, prefix, why] of v4Blocks()) {
    const size = 2 ** (32 - prefix)
    if (Math.floor(value / size) === Math.floor(n(base) / size)) return why
  }
  return null
}

/**
 * @param {number[]} b Sixteen bytes.
 * @returns {string | null}
 */
function classifyV6(b) {
  const at = (/** @type {number} */ i) => b[i] ?? 0
  if (b.every((x) => x === 0)) return 'unspecified address'
  if (b.slice(0, 15).every((x) => x === 0) && at(15) === 1) return 'loopback'
  // An IPv4 address carried inside an IPv6 one is judged as the IPv4 address it is.
  if (b.slice(0, 10).every((x) => x === 0) && at(10) === 255 && at(11) === 255) return classifyV4(b.slice(12)) ?? null
  if (b.slice(0, 12).every((x) => x === 0)) return classifyV4(b.slice(12)) ?? 'IPv4-compatible address'
  // Never public: SIIT (::ffff:0:0:0/96, RFC 2765) and local-use NAT64 (64:ff9b:1::/48, RFC 8215).
  if (b.slice(0, 8).every((x) => x === 0) && at(8) === 0xff && at(9) === 0xff && at(10) === 0 && at(11) === 0) {
    return 'IPv4-translated (::ffff:0:0:0/96)'
  }
  if (at(0) === 0 && at(1) === 0x64 && at(2) === 0xff && at(3) === 0x9b && at(4) === 0 && at(5) === 1) {
    return 'local-use NAT64 (64:ff9b:1::/48)'
  }
  if (at(0) === 0 && at(1) === 0x64 && at(2) === 0xff && at(3) === 0x9b && b.slice(4, 12).every((x) => x === 0)) {
    return classifyV4(b.slice(12)) ?? null
  }
  if (at(0) === 0x20 && at(1) === 0x02) return classifyV4(b.slice(2, 6)) ?? null
  if ((at(0) & 0xfe) === 0xfc) return 'unique local (fc00::/7)'
  if (at(0) === 0xfe && (at(1) & 0xc0) === 0x80) return 'link-local (fe80::/10)'
  if (at(0) === 0xfe && (at(1) & 0xc0) === 0xc0) return 'site-local (fec0::/10)'
  if (at(0) === 0xff) return 'multicast'
  if (at(0) === 0x20 && at(1) === 0x01 && at(2) === 0x0d && at(3) === 0xb8) return 'documentation'
  if (at(0) === 0x20 && at(1) === 0x01 && at(2) === 0 && at(3) === 0) return 'Teredo'
  // Reserved and never routed: discard-only 100::/64 (RFC 6666), benchmarking 2001:2::/48 (RFC 5180), ORCHID 2001:10::/28.
  if (at(0) === 0x01 && b.slice(1, 8).every((x) => x === 0)) return 'discard-only (100::/64)'
  if (at(0) === 0x20 && at(1) === 0x01 && at(2) === 0 && at(3) === 0x02 && at(4) === 0 && at(5) === 0) {
    return 'benchmarking (2001:2::/48)'
  }
  if (at(0) === 0x20 && at(1) === 0x01 && at(2) === 0 && (at(3) & 0xf0) === 0x10) return 'ORCHID (2001:10::/28)'
  return null
}

/**
 * Why an address must not be connected to, or null when it is public. Anything that is not an address is "blocked":
 * the guard fails closed.
 * @param {string} address
 * @returns {string | null}
 */
export function classifyAddress(address) {
  const v6 = parseIPv6(address)
  if (v6) return classifyV6(v6)
  const v4 = parseIPv4(address)
  if (v4) return classifyV4(v4)
  return 'not an IP address'
}

// Names that mean "this machine or the cloud's metadata service", whatever they resolve to.
const blockedNames = () => ['localhost', 'metadata', 'metadata.google.internal', 'instance-data']
const blockedSuffixes = () => ['.localhost', '.internal', '.local', '.localdomain', '.home.arpa']

/**
 * @param {string} hostname
 * @returns {string | null}
 */
function blockedName(hostname) {
  const lower = hostname.toLowerCase()
  const name = lower.endsWith('.') ? lower.slice(0, -1) : lower
  if (blockedNames().includes(name) || blockedSuffixes().some((s) => name.endsWith(s))) return 'internal name'
  return null
}

/**
 * @param {string} host A literal IP host, bare or in brackets.
 * @returns {string}
 */
function literalOf(host) {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

/**
 * Whether a host is an address in disguise ("2130706433", "0x7f000001"): every part of it is a number.
 * @param {string} host
 * @returns {boolean}
 */
function looksNumeric(host) {
  return host.split('.').every((p) => {
    const hex = p.toLowerCase().startsWith('0x')
    return p.length > 0 && isDigits(hex ? p.slice(2) : p, hex ? 16 : 10)
  })
}

/**
 * Resolves a name and requires every answer to be public (one private answer among public ones is refused too: the
 * connection could be handed either).
 * @param {string} host
 * @param {Resolver} resolve
 * @returns {Promise<string[]>} The addresses, all public.
 * @throws {import('./http.js').AppError} 400 UNSAFE_URL
 */
async function resolvePublic(host, resolve) {
  const literal = literalOf(host)
  if (isIP(literal) || looksNumeric(literal)) {
    const why = classifyAddress(literal)
    if (why) throw unsafe(`The address ${literal} is not allowed (${why}).`)
    return [literal]
  }
  const name = blockedName(host)
  if (name) throw unsafe(`The host ${host} is not allowed (${name}).`)
  /** @type {string[]} */
  let addresses
  try {
    addresses = await resolve(host)
  } catch {
    throw unsafe(`The host ${host} could not be resolved.`)
  }
  if (!addresses.length) throw unsafe(`The host ${host} did not resolve to an address.`)
  for (const address of addresses) {
    const why = classifyAddress(address)
    if (why) throw unsafe(`The host ${host} resolves to a ${why} address, which is not allowed.`)
  }
  return addresses
}

/**
 * The check at save time.
 * @param {string} urlText
 * @param {{ production: boolean, resolve?: Resolver, allowPrivate?: boolean }} options `production`: https only.
 *   `allowPrivate` (development and tests only; config refuses it in production) skips the address checks.
 * @returns {Promise<void>}
 * @throws {import('./http.js').AppError} 400 UNSAFE_URL
 */
export async function assertPublicUrl(urlText, { production, resolve = systemResolver, allowPrivate = false }) {
  /** @type {URL} */
  let url
  try {
    url = new URL(urlText)
  } catch {
    throw unsafe('The URL is not valid.')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !production)) {
    throw unsafe(production ? 'Only https URLs are allowed.' : 'Only http and https URLs are allowed.')
  }
  if (url.username || url.password) throw unsafe('The URL must not contain a user name or password.')
  if (!url.hostname) throw unsafe('The URL has no host.')
  if (allowPrivate) return
  await resolvePublic(url.hostname, resolve)
}

/**
 * A `lookup` for undici's connector (and net.connect): the address the socket is opened to is the one checked here.
 * @param {{ resolve?: Resolver }} [options]
 * @returns {(hostname: string, options: { all?: boolean }, callback: (err: Error | null, address?: string | { address: string, family: number }[], family?: number) => void) => void}
 */
export function guardedLookup({ resolve = systemResolver } = {}) {
  return (hostname, options, callback) => {
    resolvePublic(hostname, resolve).then(
      (addresses) => {
        const entries = addresses.map((address) => ({ address, family: isIP(address) || 4 }))
        if (options?.all) callback(null, entries)
        else callback(null, entries[0]?.address, entries[0]?.family)
      },
      (err) => callback(err),
    )
  }
}

/**
 * node:net never calls `lookup` for a host that is already an IP address, so guardedLookup cannot see a literal one:
 * this is the connect-time check for those. (The URL parser has already turned 2130706433 and 0x7f000001 into 127.0.0.1.)
 * @param {string} urlText
 * @returns {void}
 * @throws {import('./http.js').AppError} 400 UNSAFE_URL
 */
export function assertNotPrivateLiteral(urlText) {
  const host = literalOf(new URL(urlText).hostname)
  if (!isIP(host)) return
  const why = classifyAddress(host)
  if (why) throw unsafe(`The address ${host} is not allowed (${why}).`)
}
