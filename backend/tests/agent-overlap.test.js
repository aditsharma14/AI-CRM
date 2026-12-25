// An agent proposal that is confirmed while the record it names is deleted, or while its confirmer is removed, ends as if one
// ran first (plan 80 review of stage 2, ADR 0040 overlap column). The confirm goes through the same services as a click, so
// it takes the same locks; each case holds the confirm inside its transaction and runs the other request meanwhile.
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import AgentAction from '../src/models/AgentAction.js'
import { Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Note from '../src/models/Note.js'
import User from '../src/models/User.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'
import { overlap } from './overlap-helpers.js'

afterEach(() => vi.restoreAllMocks())
const api = '/api/v1'

async function proposal(ctx, role, tool, args) {
  const a = await AgentAction.create({
    orgId: ctx.org._id,
    userId: ctx.users[role]._id,
    tool,
    args,
    summary: tool,
    expiresAt: new Date(Date.now() + 600_000),
  })
  return String(a._id)
}
const confirm = (ctx, role, id) =>
  request(app).post(`${api}/ai/agent/actions/${id}/confirm`).set(bearer(ctx.tokens[role]))

describe('a confirmed proposal against a record being deleted', () => {
  it.each([
    [
      'a note',
      'create_note',
      (id) => ({ entityType: 'lead', entityId: id, body: 'Called' }),
      async (id) => Note.countDocuments({ entityId: id }),
    ],
    [
      'a task',
      'create_activity',
      (id) => ({ type: 'task', title: 'Ring back', linkedTo: { entityType: 'lead', entityId: id } }),
      async (id) => Activity.countDocuments({ 'linkedTo.entityId': id }),
    ],
  ])('%s on a lead that is deleted at the same time leaves nothing behind it', async (_n, tool, args, count) => {
    const ctx = await seedOrg('Agent overlap')
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
    const id = await proposal(ctx, 'owner', tool, args(String(lead._id)))
    const { a, b } = await overlap(
      () => confirm(ctx, 'owner', id),
      () => request(app).delete(`${api}/leads/${lead._id}`).set(bearer(ctx.tokens.owner)),
    )
    expect(b.status, 'the delete').toBe(200)
    expect([200, 400, 404, 409], JSON.stringify(a.body)).toContain(a.status)
    expect(await count(lead._id), 'orphans of the deleted lead').toBe(0)
  })

  it('a stage move on a deal that is deleted at the same time does not bring it back', async () => {
    const ctx = await seedOrg('Agent overlap')
    const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
    const id = await proposal(ctx, 'owner', 'move_deal_stage', { dealId: String(deal._id), stageKey: 'won' })
    const { b } = await overlap(
      () => confirm(ctx, 'owner', id),
      () => request(app).delete(`${api}/deals/${deal._id}`).set(bearer(ctx.tokens.owner)),
    )
    expect(b.status).toBe(200)
    expect(await Deal.exists({ _id: deal._id })).toBeNull()
  })
})

describe('a confirmed proposal by a member who is removed at the same time', () => {
  it('a note is refused or kept with the author name; a removed member owns nothing', async () => {
    const ctx = await seedOrg('Agent overlap')
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
    const id = await proposal(ctx, 'member', 'create_note', {
      entityType: 'lead',
      entityId: String(lead._id),
      body: 'Called',
    })
    const memberId = ctx.users.member._id
    const { b } = await overlap(
      () => confirm(ctx, 'member', id),
      () => request(app).delete(`${api}/org/members/${memberId}`).set(bearer(ctx.tokens.owner)),
    )
    expect(b.status).toBe(200)
    expect(await User.exists({ _id: memberId })).toBeNull()
    for (const n of await Note.find({ authorId: memberId }).lean())
      expect(n.authorName, 'author name kept').toBeTruthy()
  })
})
