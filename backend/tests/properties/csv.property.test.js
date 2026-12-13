// Property tests (fast-check) for CSV: what the export writes, the import reads back; and no cell the export writes can be
// run as a spreadsheet formula.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { csvLine, escapeCell, parseCsv } from '../../src/utils/csv.js'

const cell = fc.string({
  unit: fc.oneof(
    fc.string({ unit: 'binary', minLength: 1, maxLength: 1 }),
    fc.constantFrom(',', '"', '\n', '\r', '=', '+', '-', '@', '\t', ' ', '\uFEFF'),
  ),
  maxLength: 12,
})
const rows = fc.array(fc.array(cell, { minLength: 1, maxLength: 5 }), { minLength: 1, maxLength: 6 })
const blank = (r) => r.length === 1 && r[0] === ''

describe('CSV round trip', () => {
  it('reads back exactly what csvLine wrote (formulas defused), except rows with nothing in them', () => {
    fc.assert(
      fc.property(rows, (data) => {
        const text = data.map((r) => csvLine(r)).join('')
        const expected = data.map((r) => r.map((c) => escapeCell(c))).filter((r) => !blank(r))
        expect(parseCsv(text)).toEqual(expected)
      }),
      { numRuns: 1000 },
    )
  })

  it('no written cell starts like a formula', () => {
    fc.assert(
      fc.property(fc.string(), (value) => {
        expect(/^[=+\-@\t\r]/.test(escapeCell(value))).toBe(false)
      }),
      { numRuns: 1000 },
    )
  })

  it('parsing never throws anything but an Error about quotes or row count, whatever the text', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary' }), (text) => {
        try {
          parseCsv(text)
        } catch (err) {
          expect(err.message).toMatch(/never closed|more than/)
        }
      }),
      { numRuns: 1000 },
    )
  })
})
