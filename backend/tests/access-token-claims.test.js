// A validly signed access token that lacks a claim the app relies on is refused with 401, never run as a user with no
// org (CLAUDE.md §4: every query is scoped by the token's orgId).
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { seedOrg } from './helpers.js'

const sign = (claims) => jwt.sign(claims, process.env.JWT_ACCESS_SECRET, { expiresIn: '5m' })
const get = (token) => request(app).get('/api/v1/leads').set('Authorization', `Bearer ${token}`)

describe('access token claims', () => {
  it('accepts a token that has sub, orgId and role', async () => {
    const { org, users } = await seedOrg('Claims ok')
    const token = sign({ sub: String(users.owner._id), orgId: String(org._id), role: 'owner' })
    expect((await get(token)).status).toBe(200)
  })

  it.each([
    ['no orgId', { sub: 'u1', role: 'owner' }],
    ['an empty orgId', { sub: 'u1', orgId: '', role: 'owner' }],
    ['a non-string orgId', { sub: 'u1', orgId: { $ne: null }, role: 'owner' }],
    ['no sub', { orgId: 'o1', role: 'owner' }],
    ['no role', { sub: 'u1', orgId: 'o1' }],
    ['an unknown role', { sub: 'u1', orgId: 'o1', role: 'root' }],
  ])('refuses a signed token with %s: 401 UNAUTHORIZED', async (_name, claims) => {
    const res = await get(sign(claims))
    expect([res.status, res.body.error.code]).toEqual([401, 'UNAUTHORIZED'])
  })
})
