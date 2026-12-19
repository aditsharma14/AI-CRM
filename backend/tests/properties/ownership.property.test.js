// Property test (fast-check): the ownership policy agrees with a plain model of the rule on every role, resource,
// action and record. The model is written here from CLAUDE.md §5, not read from the code: reads see the org, a manager
// and above write the org, a member writes only what they own, nobody sets orgId, and a note's author never moves.
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import { canReassign, ownerField, sanitizeWrite, scopeFor } from '../../src/policies/ownership.js'

const ROLES = ['owner', 'admin', 'manager', 'member']
const RESOURCES = ['lead', 'deal', 'contact', 'company', 'activity', 'note']
const FIELD = {
  lead: 'ownerId',
  deal: 'ownerId',
  contact: 'ownerId',
  company: 'ownerId',
  activity: 'assigneeId',
  note: 'authorId',
}
const USERS = ['u1', 'u2', 'u3']

const role = fc.constantFrom(...ROLES)
const resource = fc.constantFrom(...RESOURCES)
const action = fc.constantFrom('read', 'write', 'delete')
const user = fc.record({ id: fc.constantFrom(...USERS), role }).map((u) => ({ ...u, orgId: 'org-1' }))

/** The model: may this user take this action on a record owned by `owner`? */
const mayAct = (u, act, owner) => act === 'read' || u.role !== 'member' || owner === u.id

/** Whether a record passes the Mongo-style equality filter scopeFor returns. */
const matches = (filter, record) => Object.entries(filter).every(([k, v]) => record[k] === v)

describe('ownership policy against a model of the rule', () => {
  it('scopeFor lets through exactly the records the rule allows', () => {
    fc.assert(
      fc.property(user, resource, action, fc.constantFrom(...USERS), (u, res, act, owner) => {
        const record = { [FIELD[res]]: owner }
        expect(matches(scopeFor(u, res, act), record)).toBe(mayAct(u, act, owner))
      }),
      { numRuns: 500 },
    )
  })

  it('the owner field is the one the table names, for every resource', () => {
    fc.assert(
      fc.property(resource, (res) => {
        expect(ownerField(res)).toBe(FIELD[res])
      }),
    )
  })

  it('canReassign is manager-and-above, and never for a note', () => {
    fc.assert(
      fc.property(user, resource, (u, res) => {
        expect(canReassign(u, res)).toBe(u.role !== 'member' && res !== 'note')
      }),
    )
  })

  it('sanitizeWrite never lets orgId through, strips a foreign owner unless the caller may reassign, and fills it on create', () => {
    fc.assert(
      fc.property(
        user,
        resource,
        fc.boolean(),
        fc.option(fc.constantFrom(...USERS), { nil: undefined }),
        fc.dictionary(fc.constantFrom('name', 'title', 'status'), fc.string()),
        (u, res, isCreate, wanted, extra) => {
          const field = FIELD[res]
          const body = { ...extra, orgId: 'another-org', ...(wanted === undefined ? {} : { [field]: wanted }) }
          const clean = sanitizeWrite(u, res, body, { isCreate })
          expect(clean).not.toHaveProperty('orgId')
          const mayMove = u.role !== 'member' && res !== 'note'
          if (!mayMove) {
            // The caller's own id on create; nothing at all on update.
            if (isCreate) expect(clean[field]).toBe(u.id)
            else expect(clean).not.toHaveProperty(field)
          } else if (wanted !== undefined) {
            expect(clean[field]).toBe(wanted)
          } else if (isCreate) {
            expect(clean[field]).toBe(u.id)
          }
          for (const k of Object.keys(extra)) expect(clean[k]).toBe(extra[k])
        },
      ),
      { numRuns: 500 },
    )
  })
})
