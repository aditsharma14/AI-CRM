// Property tests (fast-check) for cursor pagination's token: whatever sort value and id a page ends on, the cursor decodes
// to exactly them; a cursor never works for another query; and garbage is a 400, never a crash.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { decodeCursor, encodeCursor, queryFingerprint } from '../../src/utils/cursor.js'

const objectId = fc.stringMatching(/^[0-9a-f]{24}$/)
const sortValue = fc.oneof(
  fc.constant(null),
  fc.string(),
  fc.double({ noNaN: true, noDefaultInfinity: true }),
  fc.date({ noInvalidDate: true }),
)
const fingerprint = fc.string({ minLength: 1, maxLength: 12 })

describe('cursor token', () => {
  it('round-trips any sort value and id', () => {
    fc.assert(
      fc.property(fingerprint, sortValue, objectId, (fp, value, id) => {
        const out = decodeCursor(encodeCursor(fp, value, id), fp)
        expect(String(out.id)).toBe(id)
        if (value instanceof Date) expect(out.value.getTime()).toBe(value.getTime())
        else expect(out.value === value || (value === 0 && out.value === 0)).toBe(true) // JSON keeps no -0
      }),
      { numRuns: 500 },
    )
  })

  it('is refused for any other query fingerprint', () => {
    fc.assert(
      fc.property(fingerprint, fingerprint, sortValue, objectId, (a, b, value, id) => {
        fc.pre(a !== b)
        expect(() => decodeCursor(encodeCursor(a, value, id), b)).toThrow(/different filter|not a cursor/)
      }),
    )
  })

  it('answers any garbage with a 400 INVALID_CURSOR, never another error', () => {
    fc.assert(
      fc.property(
        fc.oneof(
          fc.string(),
          fc.base64String(),
          fc.json().map((j) => Buffer.from(j).toString('base64url')),
        ),
        (token) => {
          try {
            decodeCursor(token, 'fp')
          } catch (err) {
            expect(err).toMatchObject({ status: 400, code: 'INVALID_CURSOR' })
          }
        },
      ),
      { numRuns: 1000 },
    )
  })

  it('the fingerprint ignores limit and cursor, and notices a different filter value', () => {
    const queryArb = fc.dictionary(fc.constantFrom('status', 'q', 'sort', 'ownerId'), fc.string({ minLength: 1 }))
    fc.assert(
      fc.property(queryArb, fc.integer({ min: 1, max: 100 }), fc.integer({ min: 1, max: 100 }), (query, l1, l2) => {
        expect(queryFingerprint('leads', { ...query, limit: l1, cursor: 'x' })).toBe(
          queryFingerprint('leads', { ...query, limit: l2 }),
        )
      }),
    )
    fc.assert(
      fc.property(fc.string({ minLength: 1 }), fc.string({ minLength: 1 }), (a, b) => {
        fc.pre(a !== b)
        expect(queryFingerprint('leads', { status: a })).not.toBe(queryFingerprint('leads', { status: b }))
      }),
    )
  })
})
