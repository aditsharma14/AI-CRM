// Pure-function tests for the ownership policy (no DB, no HTTP).
import { describe, expect, it, vi } from 'vitest'

import { canReassign, missOrForbidden, ownerField, sanitizeWrite, scopeFor } from '../src/policies/ownership.js'

const user = (role) => ({ id: 'u1', orgId: 'o1', role })

describe('ownerField', () => {
  it.each([
    ['lead', 'ownerId'],
    ['deal', 'ownerId'],
    ['contact', 'ownerId'],
    ['company', 'ownerId'],
    ['activity', 'assigneeId'],
    ['note', 'authorId'],
  ])('%s -> %s', (resource, field) => expect(ownerField(resource)).toBe(field))

  it('throws on an unknown resource rather than silently scoping nothing', () => {
    expect(() => ownerField('invoice')).toThrow('No ownership policy for resource "invoice"')
  })
})

describe('scopeFor', () => {
  it('never narrows reads', () => {
    for (const role of ['owner', 'admin', 'manager', 'member']) expect(scopeFor(user(role), 'lead', 'read')).toEqual({})
  })

  it('narrows member writes to their own records', () => {
    expect(scopeFor(user('member'), 'lead', 'write')).toEqual({ ownerId: 'u1' })
    expect(scopeFor(user('member'), 'activity', 'write')).toEqual({ assigneeId: 'u1' })
    expect(scopeFor(user('member'), 'note', 'delete')).toEqual({ authorId: 'u1' })
  })

  it('leaves manager-and-above writes org-wide', () => {
    for (const role of ['owner', 'admin', 'manager']) expect(scopeFor(user(role), 'deal', 'write')).toEqual({})
  })
})

describe('canReassign', () => {
  it('allows manager and above, never members', () => {
    expect(canReassign(user('manager'), 'lead')).toBe(true)
    expect(canReassign(user('owner'), 'activity')).toBe(true)
    expect(canReassign(user('member'), 'lead')).toBe(false)
  })

  it('never allows changing a note author', () => {
    expect(canReassign(user('owner'), 'note')).toBe(false)
  })
})

describe('sanitizeWrite', () => {
  it('always drops orgId', () => {
    expect(sanitizeWrite(user('owner'), 'lead', { name: 'x', orgId: 'o2' })).toEqual({ name: 'x' })
  })

  it("drops a member's owner field on update", () => {
    expect(sanitizeWrite(user('member'), 'lead', { name: 'x', ownerId: 'u2' })).toEqual({ name: 'x' })
  })

  it("forces a member's owner field to themselves on create", () => {
    expect(sanitizeWrite(user('member'), 'lead', { name: 'x', ownerId: 'u2' }, { isCreate: true })).toEqual({
      name: 'x',
      ownerId: 'u1',
    })
  })

  it('keeps a manager-chosen owner, defaulting to themselves on create', () => {
    expect(sanitizeWrite(user('manager'), 'lead', { ownerId: 'u2' }, { isCreate: true })).toEqual({ ownerId: 'u2' })
    expect(sanitizeWrite(user('manager'), 'lead', {}, { isCreate: true })).toEqual({ ownerId: 'u1' })
    expect(sanitizeWrite(user('manager'), 'lead', { ownerId: 'u2' })).toEqual({ ownerId: 'u2' })
  })

  it('does not mutate the input body', () => {
    const body = { name: 'x', orgId: 'o2' }
    sanitizeWrite(user('member'), 'lead', body)
    expect(body).toEqual({ name: 'x', orgId: 'o2' })
  })
})

describe('missOrForbidden', () => {
  const model = (found) => ({ modelName: 'Lead', exists: vi.fn().mockResolvedValue(found) })

  it("asks only about the caller's org, so another tenant's id reads as unknown (404), never 403", async () => {
    const lead = model(null)
    const error = await missOrForbidden(lead, user('member'), 'id1')
    expect(lead.exists).toHaveBeenCalledWith({ _id: 'id1', orgId: 'o1' })
    expect(error).toMatchObject({ status: 404, message: 'Lead not found.' })
  })

  it("is a 403 only when the record exists in the caller's own org", async () => {
    const error = await missOrForbidden(model({ _id: 'id1' }), user('member'), 'id1')
    expect(error).toMatchObject({ status: 403, message: 'You can only change records you own.' })
  })
})
