// Unit tests of the host-name checks the SSRF guard uses (utils/ssrfHost.js): each blocked name and suffix on its own.
import { describe, expect, it } from 'vitest'

import { blockedName, isDigits, literalOf, looksNumeric } from '../src/utils/ssrfHost.js'

describe('blockedName', () => {
  it.each(['localhost', 'metadata', 'metadata.google.internal', 'instance-data', 'LOCALHOST', 'localhost.'])(
    '%s is an internal name',
    (host) => expect(blockedName(host)).toBe('internal name'),
  )
  it.each(['a.localhost', 'a.internal', 'a.local', 'a.localdomain', 'a.home.arpa'])(
    '%s ends in a blocked suffix',
    (host) => expect(blockedName(host)).toBe('internal name'),
  )
  it.each(['example.com', 'localhost.example.com', 'internal', 'xlocal', 'metadata.example.com'])(
    '%s is fine',
    (host) => expect(blockedName(host)).toBeNull(),
  )
})

describe('literalOf', () => {
  it('strips one pair of brackets and nothing else', () => {
    expect(literalOf('[::1]')).toBe('::1')
    expect(literalOf('::1')).toBe('::1')
    expect(literalOf('[::1')).toBe('[::1')
    expect(literalOf('::1]')).toBe('::1]')
  })
})

describe('isDigits and looksNumeric', () => {
  it('reads digits of a radix, in either case', () => {
    expect(isDigits('ABCdef', 16)).toBe(true)
    expect(isDigits('19', 8)).toBe(false)
    expect(isDigits('', 10)).toBe(false)
    expect(isDigits('12a', 10)).toBe(false)
    expect(isDigits('G', 16)).toBe(false)
  })
  it('knows an address in disguise from a name', () => {
    expect(looksNumeric('2130706433')).toBe(true)
    expect(looksNumeric('0x7f.0.0.1')).toBe(true)
    expect(looksNumeric('0X7F000001')).toBe(true)
    expect(looksNumeric('1..2')).toBe(false)
    expect(looksNumeric('1.2.')).toBe(false)
    expect(looksNumeric('')).toBe(false)
    expect(looksNumeric('1.example')).toBe(false)
    expect(looksNumeric('0x')).toBe(false)
  })
})
