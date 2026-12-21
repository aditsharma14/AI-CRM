// Pure-function tests for the member-management policy (no DB, no HTTP).
import { describe, expect, it } from 'vitest'

import { assertCanAssign, assertNotSelf, manageableRoles, memberMissOrForbidden } from '../src/policies/membership.js'

const actor = (role, id = 'me') => ({ id, orgId: 'o1', role })

describe('manageableRoles', () => {
  it('lets the owner manage admins, managers and members — never another owner', () => {
    expect(manageableRoles(actor('owner'))).toEqual(['admin', 'manager', 'member'])
  })

  it('lets an admin manage managers and members only', () => {
    expect(manageableRoles(actor('admin'))).toEqual(['manager', 'member'])
  })

  it('gives everyone else nothing (the route also blocks them)', () => {
    expect(manageableRoles(actor('manager'))).toEqual([])
    expect(manageableRoles(actor('member'))).toEqual([])
  })
})

describe('assertCanAssign', () => {
  it('lets only the owner grant admin', () => {
    expect(() => assertCanAssign(actor('owner'), 'admin')).not.toThrow()
    expect(() => assertCanAssign(actor('admin'), 'admin')).toThrow(
      expect.objectContaining({ status: 403, code: 'FORBIDDEN', message: 'Only the owner can grant the admin role.' }),
    )
  })

  it('lets an admin assign manager or member', () => {
    expect(() => assertCanAssign(actor('admin'), 'manager')).not.toThrow()
    expect(() => assertCanAssign(actor('admin'), 'member')).not.toThrow()
  })
})

describe('assertNotSelf', () => {
  it('refuses to act on your own account, with a message for the action', () => {
    expect(() => assertNotSelf(actor('owner', 'u1'), 'u1', 'change your own role')).toThrow(
      expect.objectContaining({ status: 403, message: "You can't change your own role." }),
    )
  })

  it('allows acting on someone else', () => {
    expect(() => assertNotSelf(actor('owner', 'u1'), 'u2', 'remove yourself')).not.toThrow()
  })
})

describe('memberMissOrForbidden', () => {
  const users = (found) => ({
    findOne: (filter) => ({
      select: async (fields) => (found && fields === 'role' && filter.orgId === 'o1' ? found : null),
    }),
  })

  it('a missing member, and the owner, are a 404 with the caller\'s message (default "Member not found.")', async () => {
    expect(await memberMissOrForbidden(users(null), actor('admin'), 'u9')).toMatchObject({
      status: 404,
      message: 'Member not found.',
    })
    expect(await memberMissOrForbidden(users({ role: 'owner' }), actor('admin'), 'u9', 'Gone.')).toMatchObject({
      status: 404,
      message: 'Gone.',
    })
  })

  it('an admin target is a 403 that says only the owner manages admins', async () => {
    expect(await memberMissOrForbidden(users({ role: 'admin' }), actor('admin'), 'u9')).toMatchObject({
      status: 403,
      message: 'Only the owner can manage admins.',
    })
  })
})
