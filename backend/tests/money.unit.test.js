// The rule for what a deal amount can be stored as: each refusal of storableMinor is tested alone (mutation survivors of stage 7).
import { describe, expect, it } from 'vitest'

import { MINOR_OF_DEAL, minorExpr, minorOrZero, storableMinor } from '../src/utils/money.js'

describe('storableMinor', () => {
  it('turns a decimal into whole minor units', () => {
    expect(storableMinor(12.34)).toBe(1234)
    expect(storableMinor(0)).toBe(0)
  })

  it.each([
    ['a string', '12'],
    ['null', null],
    ['undefined', undefined],
    ['a boolean', true],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['a negative amount', -1],
    ['a negative amount with no cents', -0.01],
    ['more than 2^53 minor units', 1e300],
  ])('refuses %s', (_name, value) => {
    expect(storableMinor(value)).toBeNull()
  })

  it('a refused amount adds 0 to a sum, a stored one adds itself', () => {
    expect(minorOrZero('12')).toBe(0)
    expect(minorOrZero(-5)).toBe(0)
    expect(minorOrZero(1.5)).toBe(150)
  })

  it('an org reads the stored field once it is ready, and falls back to the decimal until then', () => {
    expect(minorExpr(true)).toBe('$valueMinor')
    expect(minorExpr(false)).toBe(MINOR_OF_DEAL)
  })
})
