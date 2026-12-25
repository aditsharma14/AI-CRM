// A PATCH may carry `ifUpdatedAt`, the `updatedAt` the editor was looking at. If the record changed since, nothing is
// written and the answer is 409 STALE_SAVE, so a stale form can no longer erase a colleague's edit. Notes and score
// updates do not touch `updatedAt`, so they cause no false conflict. Without the token the old behaviour stays.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { Lead } from '../src/models/CRM.js'
import { bearer, makeRecord, MODELS, RENAME, seedOrg } from './helpers.js'

const RESOURCES = ['leads', 'deals', 'contacts', 'companies', 'activities', 'notes']
const patch = (ctx, resource, id, body) =>
  request(app).patch(`/api/v1/${resource}/${id}`).set(bearer(ctx.tokens.owner)).send(body)
const stamp = async (resource, id) => (await MODELS[resource].findById(id).lean()).updatedAt.toISOString()

describe.each(RESOURCES)('stale save on %s', (resource) => {
  it('is a 409 that changes nothing when the record moved on', async () => {
    const ctx = await seedOrg('Stale')
    const rec = await makeRecord(resource, ctx.org, ctx.users.owner)
    const seen = await stamp(resource, rec._id)
    await new Promise((r) => setTimeout(r, 15))
    expect((await patch(ctx, resource, rec._id, RENAME[resource])).status).toBe(200) // a colleague saves first
    const res = await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: seen })
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('STALE_SAVE')
  })

  it('saves when the token is current, and answers a new updatedAt to send next time', async () => {
    const ctx = await seedOrg('Fresh')
    const rec = await makeRecord(resource, ctx.org, ctx.users.owner)
    const seen = await stamp(resource, rec._id)
    const first = await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: seen })
    expect(first.status).toBe(200)
    const again = await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: first.body.data.updatedAt })
    expect(again.status).toBe(200)
  })

  it('still saves without the token (older API clients)', async () => {
    const ctx = await seedOrg('NoToken')
    const rec = await makeRecord(resource, ctx.org, ctx.users.owner)
    expect((await patch(ctx, resource, rec._id, RENAME[resource])).status).toBe(200)
  })

  it('answers 404 across orgs, whatever the token says', async () => {
    const ctx = await seedOrg('A')
    const other = await seedOrg('B')
    const rec = await makeRecord(resource, other.org, other.users.owner)
    const res = await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: new Date().toISOString() })
    expect(res.status).toBe(404)
  })

  it('does not store the token on the record', async () => {
    const ctx = await seedOrg('Store')
    const rec = await makeRecord(resource, ctx.org, ctx.users.owner)
    await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: await stamp(resource, rec._id) })
    expect((await MODELS[resource].findById(rec._id).lean()).ifUpdatedAt).toBeUndefined()
  })

  it('rejects a token that is not a date with a 400', async () => {
    const ctx = await seedOrg('Bad')
    const rec = await makeRecord(resource, ctx.org, ctx.users.owner)
    expect((await patch(ctx, resource, rec._id, { ...RENAME[resource], ifUpdatedAt: 'yesterday' })).status).toBe(400)
  })
})

describe('what is not a change of the record', () => {
  it('a note added in between gives no conflict', async () => {
    const ctx = await seedOrg('Notes')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const seen = await stamp('leads', lead._id)
    const note = await request(app)
      .post('/api/v1/notes')
      .set(bearer(ctx.tokens.owner))
      .send({ entityType: 'lead', entityId: String(lead._id), body: 'Called' })
    expect(note.status).toBe(201)
    expect((await patch(ctx, 'leads', lead._id, { name: 'New', ifUpdatedAt: seen })).status).toBe(200)
  })

  it('a score update gives no conflict', async () => {
    const ctx = await seedOrg('Score')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const seen = await stamp('leads', lead._id)
    await Lead.collection.updateOne({ _id: lead._id }, { $set: { prediction: { probability: 0.4, reasons: [] } } })
    expect((await patch(ctx, 'leads', lead._id, { name: 'New', ifUpdatedAt: seen })).status).toBe(200)
  })

  it('two edits of different fields without the token both survive: only the changed field is sent', async () => {
    const ctx = await seedOrg('Both')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    await patch(ctx, 'leads', lead._id, { phone: '555-0100' })
    await patch(ctx, 'leads', lead._id, { status: 'contacted' })
    const row = await Lead.findById(lead._id).lean()
    expect([row.phone, row.status]).toEqual(['555-0100', 'contacted'])
  })
})

describe('deal move-stage with fields', () => {
  it('checks the token once, before the move, and a fresh token is not defeated by the move itself', async () => {
    const ctx = await seedOrg('Move')
    const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
    const seen = await stamp('deals', deal._id)
    const move = (body) =>
      request(app).patch(`/api/v1/deals/${deal._id}/move-stage`).set(bearer(ctx.tokens.owner)).send(body)
    const ok = await move({ stageKey: 'qualified', fields: { title: 'Both', ifUpdatedAt: seen } })
    expect(ok.status).toBe(200)
    expect(ok.body.data).toMatchObject({ title: 'Both', stageKey: 'qualified' })
    const stale = await move({ stageKey: 'new', fields: { title: 'Late', ifUpdatedAt: seen } })
    expect(stale.status).toBe(409)
    expect((await MODELS.deals.findById(deal._id).lean()).stageKey).toBe('qualified')
  })
})
