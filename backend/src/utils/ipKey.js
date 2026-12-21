// @ts-check
// The key the login throttle counts a visitor under: an IPv4 address as it is, an IPv6 address as its /64.
import net from 'node:net'

/**
 * A person on IPv6 holds a whole /64 (2^64 addresses), so counting per exact address would let one guesser rotate
 * through addresses and never reach a per-address limit (audit R1-12). An IPv4-mapped IPv6 address (`::ffff:1.2.3.4`,
 * what a dual-stack socket reports) counts as the IPv4 address it carries. Anything that is not an IP address comes back
 * as it was.
 * @param {string} ip
 * @returns {string}
 */
export function throttleIpKey(ip) {
  const bare = ip.split('%')[0] ?? ip // a zone id ("fe80::1%eth0") is not part of the address
  if (net.isIPv4(bare)) return bare
  if (!net.isIPv6(bare)) return ip
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare)?.[1]
  if (mapped && net.isIPv4(mapped)) return mapped
  const [head = '', tail] = bare.toLowerCase().split('::')
  const groups = (/** @type {string} */ part) => (part === '' ? [] : part.split(':'))
  const left = groups(head)
  const right = tail === undefined ? [] : groups(tail)
  const missing = 8 - left.length - right.length
  const all = (tail === undefined ? left : [...left, ...Array(Math.max(missing, 0)).fill('0'), ...right]).map((g) =>
    parseInt(g, 16),
  )
  // The same mapped address in its hex form (`::ffff:102:304`, as a proxy may write it) is the IPv4 address it carries.
  if (all.slice(0, 5).every((g) => g === 0) && all[5] === 0xffff) {
    const [hi = 0, lo = 0] = all.slice(6)
    return [hi >> 8, hi & 255, lo >> 8, lo & 255].join('.')
  }
  // 0::/64 is no visitor's own network: `::`, `::1` and the other addresses there are single hosts, so each keeps its own
  // key and does not share a bucket with the rest (audit R3-11).
  if (all.slice(0, 4).every((g) => g === 0)) return all.map((g) => g.toString(16)).join(':')
  return `${all
    .slice(0, 4)
    .map((g) => g.toString(16))
    .join(':')}::/64`
}
