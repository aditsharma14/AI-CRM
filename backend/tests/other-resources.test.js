// Update scoping for the owned resources outside the main leads/deals matrix.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { bearer, makeRecord, RENAME, seedOrg } from './helpers.js'

const RESOURCES = ['contacts', 'companies', 'activities', 'notes']

const cases = RESOURCES.flatMap((resource) => [
  { resource, role: 'member', whose: 'own', status: 200 },
  { resource, role: 'member', whose: 'others', status: 403 },
  { resource, role: 'manager', whose: 'others', status: 200 },
])

let ctx

beforeAll(async () => {
  ctx = await seedOrg('Other')
})

describe('ownership on contacts, companies, activities, notes', () => {
  it.each(cases)('$resource: $role update on $whose record -> $status', async ({ resource, role, whose, status }) => {
    const ownerUser = whose === 'own' ? ctx.users[role] : ctx.users.owner
    const record = await makeRecord(resource, ctx.org, ownerUser)
    const res = await request(app)
      .patch(`/api/v1/${resource}/${record._id}`)
      .set(bearer(ctx.tokens[role]))
      .send(RENAME[resource])
    expect(res.status).toBe(status)
    if (status === 403) expect(res.body.error.code).toBe('FORBIDDEN')
  })
})

// §7.1: an optional field left blank is omitted, for an enum too (the company form sends size: '').
describe('company size', () => {
  const create = (body) =>
    request(app)
      .post('/api/v1/companies')
      .set(bearer(ctx.tokens.owner))
      .send({ name: 'Sized', ...body })

  it("treats '' as omitted", async () => {
    const res = await create({ size: '' })
    expect(res.status, JSON.stringify(res.body.error)).toBe(201)
    expect(res.body.data.size).toBeUndefined()
  })

  it('still refuses a size that is not on the scale', async () => {
    const res = await create({ size: 'huge' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('VALIDATION_ERROR')
  })

  it('keeps a valid size', async () => {
    expect((await create({ size: '51-200' })).body.data.size).toBe('51-200')
  })
})
