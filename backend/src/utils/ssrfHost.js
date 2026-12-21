// @ts-check
// Host-name checks of the SSRF guard (utils/ssrf.js): internal names, bracketed IP literals, and numbers that are addresses in
// disguise. Split out of ssrf.js to keep it under the file-size rule (ADR 0034).

/**
 * @param {string} part
 * @param {number} radix
 * @returns {boolean} Every character is a digit of that radix (and there is at least one).
 */
export function isDigits(part, radix) {
  if (!part) return false
  for (const ch of part.toLowerCase()) {
    const v = parseInt(ch, 16)
    if (Number.isNaN(v) || v >= radix) return false
  }
  return true
}

// Names that mean "this machine or the cloud's metadata service", whatever they resolve to.
const blockedNames = () => ['localhost', 'metadata', 'metadata.google.internal', 'instance-data']
const blockedSuffixes = () => ['.localhost', '.internal', '.local', '.localdomain', '.home.arpa']

/**
 * @param {string} hostname
 * @returns {string | null}
 */
export function blockedName(hostname) {
  const lower = hostname.toLowerCase()
  const name = lower.endsWith('.') ? lower.slice(0, -1) : lower
  if (blockedNames().includes(name) || blockedSuffixes().some((s) => name.endsWith(s))) return 'internal name'
  return null
}

/**
 * @param {string} host A literal IP host, bare or in brackets.
 * @returns {string}
 */
export function literalOf(host) {
  return host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host
}

/**
 * Whether a host is an address in disguise ("2130706433", "0x7f000001"): every part of it is a number.
 * @param {string} host
 * @returns {boolean}
 */
export function looksNumeric(host) {
  return host.split('.').every((p) => {
    const hex = p.toLowerCase().startsWith('0x')
    return p.length > 0 && isDigits(hex ? p.slice(2) : p, hex ? 16 : 10)
  })
}
