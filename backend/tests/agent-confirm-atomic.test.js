// Confirming an agent action is one transaction: the claim, the write and the `done` mark commit together or not at
// all. So a crash can never leave a record behind an action marked failed (a retry would write it twice), nor leave an
// action in `confirming` that nothing can resolve. Every case counts the records: always 0 or 1.
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import AgentAction from '../src/models/AgentAction.js'
import { Lead } from '../src/models/CRM.js'
import Note from '../src/models/Note.js'
import { bearer, seedOrg } from './helpers.js'

afterEach(() => vi.restoreAllMocks())

async function propose(entityId) {
  const ctx = await seedOrg('Confirm atomic')
  const lead = await Lead.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
  const action = await AgentAction.create({
    orgId: ctx.org._id,
    userId: ctx.users.owner._id,
    tool: 'create_note',
    args: { entityType: 'lead', entityId: entityId ?? String(lead._id), body: 'Called, will ring back' },
    summary: 'Add a note',
    expiresAt: new Date(Date.now() + 600_000),
  })
  return { ctx, lead, id: String(action._id) }
}
const confirm = (ctx, id) => request(app).post(`/api/v1/ai/agent/actions/${id}/confirm`).set(bearer(ctx.tokens.owner))
const notes = (ctx) => Note.countDocuments({ orgId: ctx.org._id })
const stateOf = async (id) => (await AgentAction.findById(id).lean()).state

describe('confirm is atomic', () => {
  it('the final save fails: no note, the action is still pending, and a retry writes exactly one', async () => {
    const { ctx, id } = await propose()
    vi.spyOn(AgentAction.prototype, 'save').mockRejectedValueOnce(new Error('connection lost'))
    expect((await confirm(ctx, id)).status).toBe(500)
    expect(await notes(ctx)).toBe(0)
    expect(await stateOf(id)).toBe('pending')
    expect((await confirm(ctx, id)).status).toBe(200)
    expect(await notes(ctx)).toBe(1)
    expect(await stateOf(id)).toBe('done')
  })

  it('the write itself fails with an unknown error: no note, still pending', async () => {
    const { ctx, id } = await propose()
    vi.spyOn(Note, 'create').mockRejectedValueOnce(new Error('socket hang up'))
    expect((await confirm(ctx, id)).status).toBe(500)
    expect(await notes(ctx)).toBe(0)
    expect(await stateOf(id)).toBe('pending')
  })

  it('a business refusal (the lead is gone) is failed, with no note, and is not retried', async () => {
    const { ctx, lead, id } = await propose()
    await Lead.deleteOne({ _id: lead._id })
    const refused = await confirm(ctx, id)
    expect(refused.status).toBe(400)
    expect(await notes(ctx)).toBe(0)
    const row = await AgentAction.findById(id).lean()
    expect(row.state).toBe('failed')
    expect(row.error.code).toBe(refused.body.error.code)
    expect((await confirm(ctx, id)).status).toBe(409)
  })

  it('two confirms at once: one note', async () => {
    const { ctx, id } = await propose()
    const both = await Promise.all([confirm(ctx, id), confirm(ctx, id)])
    expect(both.map((r) => r.status).sort()).toEqual([200, 409])
    expect(await notes(ctx)).toBe(1)
  })

  it('an action left in `confirming` by the old code reads as failed, says to check the record, and is never run', async () => {
    const { ctx, id } = await propose()
    await AgentAction.updateOne({ _id: id }, { $set: { state: 'confirming' } })
    const res = await confirm(ctx, id)
    expect(res.status).toBe(409)
    expect(res.body.error.message).toMatch(/check the record before trying again/i)
    expect(await notes(ctx)).toBe(0)
    const row = await AgentAction.findById(id).lean()
    expect(row.state).toBe('failed')
    expect(row.error.message).toMatch(/check the record/i)
  })
})
