// integrations:manage is owner and admin only, and the frontend's copy of the matrix says the same for every cell.
import { describe, expect, it } from 'vitest'

import { hasPermission as frontendHas } from '../../frontend/src/lib/constants.js'
import { hasPermission, ROLES } from '../src/utils/permissions.js'

describe('integrations:manage', () => {
  it('is granted to owner and admin, and to no other role', () => {
    expect(ROLES.filter((r) => hasPermission(r, 'integrations', 'manage'))).toEqual(['owner', 'admin'])
  })
  it('an unknown role or resource gets nothing', () => {
    expect(hasPermission(/** @type {never} */ ('guest'), 'integrations', 'manage')).toBe(false)
    expect(hasPermission('owner', /** @type {never} */ ('nope'), 'manage')).toBe(false)
  })
})

describe('the two permission files agree', () => {
  const resources = ['org', 'members', 'pipeline', 'crm', 'reports', 'ai', 'integrations']
  const actions = ['manage', 'configure', 'read', 'write', 'delete', 'view', 'use']
  it('every role, resource and action gives the same answer in the backend and the frontend mirror', () => {
    for (const role of ROLES)
      for (const resource of resources)
        for (const action of actions) {
          expect(frontendHas(role, resource, action), `${role} ${resource}:${action}`).toBe(
            hasPermission(role, resource, action),
          )
        }
  })
})
