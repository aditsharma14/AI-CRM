// What a removed member leaves behind (plan 80, D6, D9, D11, ADR 0040): their records move to someone still in the org, in the
// removal's own transaction; they leave the teams; a note's author stays a fact; and assigning a record to a member being
// removed cannot end with a record owned by nobody.
import mongoose from 'mongoose'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { auditReferences } from '../scripts/audit-references.js'
import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { crud as leadCrud } from '../src/services/leadsService.js'
import { removeMember } from '../src/services/orgAdminService.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1'
const TYPES = ['leads', 'deals', 'contacts', 'companies', 'activities']
const MODEL = { leads: Lead, deals: Deal, contacts: Contact, companies: Company, activities: Activity }
const FIELD = {
  leads: 'ownerId',
  deals: 'ownerId',
  contacts: 'ownerId',
  companies: 'ownerId',
  activities: 'assigneeId',
}

/** An org where `member` holds one record of each type, sits in a team and wrote a note. */
async function orgWithWork() {
  const ctx = await seedOrg('Leaver')
  const { org, users } = ctx
  const mine = {}
  for (const t of TYPES) mine[t] = await makeRecord(t, org, users.member)
  await Organization.updateOne(
    { _id: org._id },
    { $push: { teams: { name: 'Sales', memberIds: [users.member._id, users.manager._id] } } },
  )
  const note = await Note.create({
    orgId: org._id,
    entityType: 'lead',
    entityId: mine.leads._id,
    body: 'Called them',
    authorId: users.member._id,
  })
  return { ...ctx, mine, note }
}
const remove = (ctx, id, query = '') =>
  request(app).delete(`${api}/org/members/${id}${query}`).set(bearer(ctx.tokens.owner))
const ownerOf = async (t, id) => String((await MODEL[t].findById(id).lean())[FIELD[t]])

describe('removing a member moves what they own', () => {
  it('to the person removing them, by default: the lead converts, nothing is left owned by a removed user', async () => {
    const ctx = await orgWithWork()
    const res = await remove(ctx, ctx.users.member._id)
    expect(res.status).toBe(200)
    for (const t of TYPES) expect(await ownerOf(t, ctx.mine[t]._id), t).toBe(String(ctx.users.owner._id))
    const convert = await request(app)
      .post(`${api}/leads/${ctx.mine.leads._id}/convert`)
      .set(bearer(ctx.tokens.owner))
      .send({})
    expect(convert.status).toBe(201)
    const report = await auditReferences(mongoose.connection.db)
    const owners = report.filter((r) => r.field === 'ownerId' || r.field === 'assigneeId')
    expect(owners.map((r) => [r.from, r.field, r.dangling])).toSatisfy((rows) => rows.every((r) => r[2] === 0))
  })

  it('to the member the admin chooses, and only that org: another org is untouched', async () => {
    const ctx = await orgWithWork()
    const other = await seedOrg('Bystander')
    const theirs = await makeRecord('leads', other.org, other.users.member)
    const res = await remove(ctx, ctx.users.member._id, `?reassignTo=${ctx.users.manager._id}`)
    expect(res.status).toBe(200)
    for (const t of TYPES) expect(await ownerOf(t, ctx.mine[t]._id), t).toBe(String(ctx.users.manager._id))
    expect(await ownerOf('leads', theirs._id)).toBe(String(other.users.member._id))
  })

  it('leaves the teams, and keeps who wrote a note', async () => {
    const ctx = await orgWithWork()
    await remove(ctx, ctx.users.member._id)
    const org = await Organization.findById(ctx.org._id).lean()
    expect(org.teams[0].memberIds.map(String)).toEqual([String(ctx.users.manager._id)])
    expect(String((await Note.findById(ctx.note._id).lean()).authorId)).toBe(String(ctx.users.member._id))
  })

  it('writes one audit entry that counts what moved', async () => {
    const ctx = await orgWithWork()
    await remove(ctx, ctx.users.member._id)
    const entries = await ActivityLog.find({ orgId: ctx.org._id, action: 'member_remove' }).lean()
    expect(entries).toHaveLength(1)
    expect(entries[0].message).toMatch(/moved 1 lead, 1 deal, 1 contact, 1 company, 1 task to /)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, entityType: 'lead' })).toBe(0) // no entry per record
  })

  it.each([
    ['another org’s user', async () => (await seedOrg('Elsewhere')).users.owner._id],
    ['an unknown id', async () => new mongoose.Types.ObjectId()],
    ['the removed member', async (ctx) => ctx.users.member._id],
  ])('refuses %s as the new owner with 400 and changes nothing', async (_name, target) => {
    const ctx = await orgWithWork()
    const res = await remove(ctx, ctx.users.member._id, `?reassignTo=${await target(ctx)}`)
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('INVALID_OWNER')
    expect(await User.exists({ _id: ctx.users.member._id })).toBeTruthy()
    for (const t of TYPES) expect(await ownerOf(t, ctx.mine[t]._id), t).toBe(String(ctx.users.member._id))
  })

  it('a failure half way rolls everything back: the member stays and owns their records', async () => {
    const ctx = await orgWithWork()
    const spy = vi.spyOn(Activity, 'updateMany').mockRejectedValueOnce(new Error('disk full'))
    const res = await remove(ctx, ctx.users.member._id)
    spy.mockRestore()
    expect(res.status).toBe(500)
    expect(await User.exists({ _id: ctx.users.member._id })).toBeTruthy()
    for (const t of TYPES) expect(await ownerOf(t, ctx.mine[t]._id), t).toBe(String(ctx.users.member._id))
    expect((await Organization.findById(ctx.org._id).lean()).teams[0].memberIds).toHaveLength(2)
  })

  it('says how many records will move: GET /org/members/:id/records', async () => {
    const ctx = await orgWithWork()
    const res = await request(app)
      .get(`${api}/org/members/${ctx.users.member._id}/records`)
      .set(bearer(ctx.tokens.owner))
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ leads: 1, deals: 1, contacts: 1, companies: 1, activities: 1 })
  })
})

describe('assigning a record to a member while they are being removed (D11)', () => {
  it('never ends with a record owned by someone who is gone', async () => {
    const ctx = await seedOrg('Race')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const actor = { id: String(ctx.users.owner._id), orgId: String(ctx.org._id), role: 'owner' }
    // A: assigns the lead to the member, and has not committed yet.
    const session = await mongoose.startSession()
    session.startTransaction()
    await leadCrud.update(actor, String(lead._id), { ownerId: String(ctx.users.member._id) }, { session })
    // B: removes that member meanwhile (it must wait for A, or see A's write).
    const removal = removeMember(actor, String(ctx.users.member._id))
    await new Promise((resolve) => setTimeout(resolve, 400))
    await session.commitTransaction()
    await session.endSession()
    await removal.catch(() => {})
    const owner = String((await Lead.findById(lead._id).lean()).ownerId)
    expect(await User.exists({ _id: owner }), 'the lead is owned by a user who still exists').toBeTruthy()
  })
})

describe('history keeps the names of people who left (D10)', () => {
  it('the dashboard and a note still name the removed member, marked as removed', async () => {
    const ctx = await orgWithWork()
    const made = await request(app).post(`${api}/leads`).set(bearer(ctx.tokens.member)).send({ name: 'By the leaver' })
    expect(made.status).toBe(201)
    await remove(ctx, ctx.users.member._id)
    const dash = await request(app).get(`${api}/dashboard/overview`).set(bearer(ctx.tokens.owner))
    const mine = dash.body.data.recentActivity.filter((e) => e.entityType === 'lead')
    expect(mine.length).toBeGreaterThan(0)
    for (const e of mine) expect(e.userId).toEqual({ name: ctx.users.member.name, removed: true })
    const notes = await request(app)
      .get(`${api}/notes?entityType=lead&entityId=${ctx.mine.leads._id}`)
      .set(bearer(ctx.tokens.owner))
    expect(notes.status).toBe(200)
    expect(notes.body.data[0].authorId).toEqual({ name: ctx.users.member.name, removed: true })
    expect(notes.body.data[0]).not.toHaveProperty('authorName')
  })
})
