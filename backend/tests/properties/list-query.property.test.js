// Property tests (fast-check) for the strict list queries: the spec's own keys and values are accepted, and anything else
// (an unknown key, an operator-shaped key, a repeated key, a bad sort, an oversized limit) is refused, never ignored.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { dealListQuery } from '../../src/schemas/deals.js'
import { leadListQuery } from '../../src/schemas/leads.js'

const known = ['cursor', 'limit', 'status', 'ownerId', 'companyId', 'sort', 'q']
const oid = fc.stringMatching(/^[0-9a-f]{24}$/)
const valid = fc.record(
  {
    limit: fc.integer({ min: 1, max: 100 }),
    status: fc.constantFrom('new', 'contacted', 'qualified', 'unqualified', 'converted'),
    ownerId: oid,
    companyId: oid,
    sort: fc.constantFrom('name', '-name', 'score', '-score', 'createdAt', '-createdAt'),
    q: fc.string({ maxLength: 40 }),
    cursor: fc.string({ maxLength: 200 }),
  },
  { requiredKeys: [] },
)

describe('strict list query (leads)', () => {
  it('accepts every combination the spec allows', () => {
    fc.assert(
      fc.property(valid, (q) => {
        expect(leadListQuery.safeParse(q).success).toBe(true)
      }),
      { numRuns: 500 },
    )
  })

  it('refuses any key the spec does not list, with any value', () => {
    fc.assert(
      fc.property(valid, fc.string({ minLength: 1, maxLength: 20 }), fc.string(), (q, key, value) => {
        fc.pre(!known.includes(key))
        expect(leadListQuery.safeParse({ ...q, [key]: value }).success).toBe(false)
      }),
      { numRuns: 500 },
    )
  })

  it('refuses operator-shaped and repeated values', () => {
    fc.assert(
      fc.property(
        valid,
        fc.constantFrom('status', 'ownerId', 'q', 'sort'),
        fc.array(fc.string(), { minLength: 2 }),
        (q, key, many) => {
          expect(leadListQuery.safeParse({ ...q, [key]: many }).success).toBe(false)
          expect(leadListQuery.safeParse({ ...q, [key]: { $ne: 'x' } }).success).toBe(false)
        },
      ),
    )
  })

  it('refuses a limit outside its range and a sort outside the list', () => {
    fc.assert(
      fc.property(fc.oneof(fc.integer({ max: 0 }), fc.integer({ min: 101 })), (limit) => {
        expect(leadListQuery.safeParse({ limit }).success).toBe(false)
      }),
    )
    fc.assert(
      fc.property(fc.string(), (sort) => {
        fc.pre(!['name', 'score', 'createdAt'].some((f) => sort === f || sort === `-${f}`))
        expect(leadListQuery.safeParse({ sort }).success).toBe(false)
      }),
    )
  })

  it('a cursor list refuses ?page=, whatever the page', () => {
    for (const schema of [leadListQuery, dealListQuery]) {
      fc.assert(
        fc.property(fc.integer(), (page) => {
          expect(schema.safeParse({ page }).success).toBe(false)
        }),
      )
    }
  })
})
