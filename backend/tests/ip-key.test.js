// The login throttle counts an IPv6 visitor by its /64 (the network a single subscriber controls), and an IPv4 one by address (audit R1-12).
import { describe, expect, it } from 'vitest'

import { throttleIpKey } from '../src/utils/ipKey.js'

describe('throttleIpKey', () => {
  it.each(['203.0.113.7', '10.0.0.1', '255.255.255.255'])('leaves the IPv4 address %s as it is', (ip) => {
    expect(throttleIpKey(ip)).toBe(ip)
  })

  it('treats an IPv4-mapped IPv6 address as the IPv4 address it carries', () => {
    expect(throttleIpKey('::ffff:203.0.113.7')).toBe('203.0.113.7')
    expect(throttleIpKey('::FFFF:203.0.113.7')).toBe('203.0.113.7')
  })

  it('keeps the first 64 bits of an IPv6 address, so every host of one /64 shares a key', () => {
    const key = throttleIpKey('2001:db8:1:2:3:4:5:6')
    expect(key).toBe('2001:db8:1:2::/64')
    for (const same of [
      '2001:db8:1:2::1',
      '2001:0db8:0001:0002:ffff:ffff:ffff:ffff',
      '2001:DB8:1:2:a::b',
      '2001:db8:1:2::',
    ])
      expect(throttleIpKey(same)).toBe(key)
  })

  it('gives another /64 another key', () => {
    expect(throttleIpKey('2001:db8:1:3::1')).not.toBe(throttleIpKey('2001:db8:1:2::1'))
    expect(throttleIpKey('2001:db9:1:2::1')).not.toBe(throttleIpKey('2001:db8:1:2::1'))
  })

  it('treats the hex form of an IPv4-mapped address as the IPv4 address it carries (audit R3-11)', () => {
    expect(throttleIpKey('::ffff:102:304')).toBe('1.2.3.4')
    expect(throttleIpKey('::ffff:506:708')).toBe('5.6.7.8')
    expect(throttleIpKey('0:0:0:0:0:ffff:cb00:7107')).toBe('203.0.113.7')
    expect(throttleIpKey('::FFFF:CB00:7107')).toBe('203.0.113.7')
    expect(throttleIpKey('::ffff:102:304')).not.toBe(throttleIpKey('::ffff:506:708'))
  })

  it('gives :: and ::1 and the rest of 0::/64 a key each, not one shared bucket (audit R3-11)', () => {
    const keys = ['::', '::1', '::2', '::ffff', '0:0:0:0:1::'].map(throttleIpKey)
    expect(new Set(keys).size).toBe(keys.length)
    expect(throttleIpKey('::1')).toBe('0:0:0:0:0:0:0:1')
  })

  it('expands :: correctly, and drops a zone id', () => {
    expect(throttleIpKey('fe80::1%eth0')).toBe('fe80:0:0:0::/64')
    expect(throttleIpKey('2001:db8::')).toBe('2001:db8:0:0::/64')
  })

  it('returns anything that is not an IP address untouched (the throttle still counts it)', () => {
    expect(throttleIpKey('unknown')).toBe('unknown')
    expect(throttleIpKey('')).toBe('')
  })
})
