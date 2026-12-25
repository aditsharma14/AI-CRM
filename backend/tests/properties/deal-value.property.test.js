// Property test (fast-check, seeded): `dealValue` accepts EVERY amount with at most 2 decimals from 0 to 10 billion,
// and refuses every amount with 3 or more. The first version compared v * 100 to its rounding with a fixed 1e-6, which
// refused about 8% of valid amounts up to 1e9 (679518137.93 among them) and accepted 1.0000000001.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { DEAL_VALUE_MAX, dealValue } from '../../src/utils/validators.js'

const SEED = 20261225
const RUNS = 10_000
const accepted = (v) => dealValue.safeParse(v).success

describe('dealValue (property)', () => {
  it('accepts every 2-decimal amount over the whole range', () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: DEAL_VALUE_MAX * 100 }), (cents) => accepted(cents / 100)),
      { seed: SEED, numRuns: RUNS },
    )
  })

  it('refuses every amount with 3 to 8 decimals that the number can really hold', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 99_999_999 }), // whole part: with 8 decimals still under 16 digits
        fc.integer({ min: 3, max: 8 }),
        fc.integer({ min: 1, max: 99_999_999 }),
        (whole, decimals, tail) => {
          const frac = String(tail).padStart(decimals, '0').slice(-decimals)
          fc.pre(/[1-9]/.test(frac.slice(2))) // something beyond the second decimal
          const text = `${whole}.${frac}`
          const v = Number(text)
          fc.pre(String(v) === text.replace(/0+$/, '')) // the double really holds this text
          return !accepted(v)
        },
      ),
      { seed: SEED, numRuns: RUNS },
    )
  })

  it('refuses 1.0000000001, one above the maximum, a negative and a non-number', () => {
    for (const v of [1.0000000001, DEAL_VALUE_MAX + 0.01, -0.01, Number.NaN, Infinity, 1e300])
      expect(accepted(v)).toBe(false)
    expect(accepted(DEAL_VALUE_MAX)).toBe(true)
    expect(accepted(679518137.93)).toBe(true)
  })
})
