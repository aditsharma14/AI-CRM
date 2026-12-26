// The shared CRM write path and the two small resources built on it, through the API: who may be named as an owner and
// what that costs, that a write and its audit entry and search-index job stand or fall together, the words of the 404s,
// the toggle, the time-range rule and the note's text and author. Written for the stage 7 mutation survivors of
// crudService.js, activitiesService.js and notesService.js (ownership, tenancy).
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import User from '../src/models/User.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1'
const was = { aiEnabled: env.aiEnabled }
afterEach(() => {
  Object.assign(env, was)
  vi.restoreAllMocks()
})
const post = (ctx, role, path, body) => request(app).post(`${api}${path}`).set(bearer(ctx.tokens[role])).send(body)
const patch = (ctx, role, path, body) => request(app).patch(`${api}${path}`).set(bearer(ctx.tokens[role])).send(body)
const get = (ctx, role, path) => request(app).get(`${api}${path}`).set(bearer(ctx.tokens[role]))
/** Makes the next audit write succeed and then fail, so the whole transaction must be undone. */
function failAfterAudit() {
  const real = ActivityLog.create.bind(ActivityLog)
  return vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
    await real(...args)
    throw new Error('boom after the audit entry')
  })
}

describe('naming an owner', () => {
  it("another org's user is refused in words, a member of this org is accepted and its row is touched", async () => {
    const mine = await seedOrg('Owner mine')
    const theirs = await seedOrg('Owner theirs')
    const refused = await post(mine, 'manager', '/leads', { name: 'L', ownerId: String(theirs.users.member._id) })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toMatchObject({
      code: 'INVALID_OWNER',
      message: 'ownerId must be a member of your organization.',
    })
    const before = (await User.findById(mine.users.member._id)).updatedAt
    await new Promise((r) => setTimeout(r, 15))
    const ok = await post(mine, 'manager', '/leads', { name: 'L2', ownerId: String(mine.users.member._id) })
    expect(ok.status).toBe(201)
    expect(String(ok.body.data.ownerId)).toBe(String(mine.users.member._id))
    expect((await User.findById(mine.users.member._id)).updatedAt.getTime()).toBeGreaterThan(before.getTime())
  })

  it('a member cannot give a record away: another owner is dropped, themselves is kept', async () => {
    const ctx = await seedOrg('Owner member')
    const other = await post(ctx, 'member', '/leads', { name: 'Mine', ownerId: String(ctx.users.manager._id) })
    expect(other.status).toBe(201)
    expect(String(other.body.data.ownerId)).toBe(String(ctx.users.member._id))
    const self = await post(ctx, 'member', '/leads', { name: 'Self', ownerId: String(ctx.users.member._id) })
    expect(String(self.body.data.ownerId)).toBe(String(ctx.users.member._id))
  })

  it('a writer whose own row is gone is refused as having an invalid token, in words', async () => {
    const ctx = await seedOrg('Owner gone')
    await User.collection.deleteOne({ _id: ctx.users.member._id })
    const res = await post(ctx, 'member', '/leads', { name: 'Ghost', ownerId: String(ctx.users.member._id) })
    expect(res.status).toBe(401)
    expect(res.body.error.message).toBe('Invalid or expired access token.')
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })
})

describe('a write, its audit entry, its index job and the owner lock stand or fall together', () => {
  it('create, update and delete each queue the index job, and a failure after the audit entry leaves nothing', async () => {
    env.aiEnabled = true
    const ctx = await seedOrg('Index jobs')
    const made = await post(ctx, 'manager', '/contacts', { name: 'Indexed' })
    const id = made.body.data._id
    expect(await RagIndexJob.findOne({ orgId: ctx.org._id, recordId: id })).toMatchObject({
      recordType: 'contact',
      kind: 'index',
    })
    await RagIndexJob.deleteMany({ orgId: ctx.org._id })
    expect((await patch(ctx, 'manager', `/contacts/${id}`, { name: 'Renamed' })).status).toBe(200)
    expect(await RagIndexJob.findOne({ orgId: ctx.org._id, recordId: id })).toMatchObject({
      recordType: 'contact',
      kind: 'index',
    })
    expect((await request(app).delete(`${api}/contacts/${id}`).set(bearer(ctx.tokens.manager))).status).toBe(200)
    expect(await RagIndexJob.findOne({ orgId: ctx.org._id, recordId: id, state: 'queued' })).toMatchObject({
      kind: 'delete',
    })
  })

  it('a failure after the audit entry undoes the record, the job and the owner lock', async () => {
    env.aiEnabled = true
    const ctx = await seedOrg('Atomic crud')
    const lockBefore = (await User.findById(ctx.users.member._id)).updatedAt
    failAfterAudit()
    const res = await post(ctx, 'manager', '/contacts', { name: 'Never', ownerId: String(ctx.users.member._id) })
    expect(res.status).toBe(500)
    vi.restoreAllMocks()
    expect(await Contact.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await RagIndexJob.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, action: 'create' })).toBe(0)
    expect((await User.findById(ctx.users.member._id)).updatedAt.getTime()).toBe(lockBefore.getTime())

    const made = await post(ctx, 'manager', '/contacts', { name: 'Stays' })
    const id = made.body.data._id
    await RagIndexJob.deleteMany({ orgId: ctx.org._id })
    failAfterAudit()
    expect((await patch(ctx, 'manager', `/contacts/${id}`, { name: 'Changed' })).status).toBe(500)
    expect((await request(app).delete(`${api}/contacts/${id}`).set(bearer(ctx.tokens.manager))).status).toBe(500)
    vi.restoreAllMocks()
    expect((await Contact.findById(id)).name).toBe('Stays')
    expect(await RagIndexJob.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, action: { $in: ['update', 'delete'] } })).toBe(0)
  })
})

describe('reading', () => {
  it('a lead list shows its company by name, in both list shapes; an unknown id says what it was', async () => {
    const ctx = await seedOrg('Reading')
    const company = await Company.create({ orgId: ctx.org._id, name: 'Acme Co', ownerId: ctx.users.owner._id })
    await Lead.create({
      orgId: ctx.org._id,
      name: 'With company',
      ownerId: ctx.users.owner._id,
      companyId: company._id,
    })
    const list = await get(ctx, 'owner', '/leads?limit=5')
    expect(list.body.data[0].companyId).toMatchObject({ name: 'Acme Co' })
    expect(list.body.meta).toHaveProperty('hasMore')
    const page = await get(ctx, 'owner', '/contacts')
    expect(page.body.meta).toMatchObject({ page: 1 })
    const missing = await get(ctx, 'owner', '/leads/64b7f0f0f0f0f0f0f0f0f0f0')
    expect(missing.status).toBe(404)
    expect(missing.body.error.message).toBe('Lead not found.')
  })
})

describe('activities', () => {
  const make = (ctx, who = 'owner', over = {}) =>
    Activity.create({ orgId: ctx.org._id, type: 'task', title: 'Call Ana', assigneeId: ctx.users[who]._id, ...over })

  it('toggle flips done and open, counts the version, says what it did, and is one transaction', async () => {
    const ctx = await seedOrg('Toggle')
    const task = await make(ctx)
    const done = await patch(ctx, 'owner', `/activities/${task._id}/toggle-status`, {})
    expect(done.status).toBe(200)
    expect(done.body.data.status).toBe('done')
    expect(done.body.data.version).toBe((task.version ?? 1) + 1)
    expect((await ActivityLog.findOne({ orgId: ctx.org._id, action: 'toggle' }).sort({ createdAt: -1 })).message).toBe(
      'Marked task "Call Ana" as done',
    )
    const open = await patch(ctx, 'owner', `/activities/${task._id}/toggle-status`, {})
    expect(open.body.data.status).toBe('open')
    const entries = await ActivityLog.find({ orgId: ctx.org._id, action: 'toggle' }).sort({ createdAt: 1 })
    expect(entries.map((e) => e.message)).toEqual(['Marked task "Call Ana" as done', 'Reopened task "Call Ana"'])
    expect(entries[0]).toMatchObject({ entityType: 'activity' })
    failAfterAudit()
    expect((await patch(ctx, 'owner', `/activities/${task._id}/toggle-status`, {})).status).toBe(500)
    vi.restoreAllMocks()
    expect((await Activity.findById(task._id)).status).toBe('open')
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, action: 'toggle' })).toBe(2)
  })

  it("a member toggles their own task but not another's (403); another org's and an unknown id are 404", async () => {
    const ctx = await seedOrg('Toggle owner')
    const theirs = await seedOrg('Toggle theirs')
    const others = await make(ctx, 'manager')
    const mine = await make(ctx, 'member')
    expect((await patch(ctx, 'member', `/activities/${others._id}/toggle-status`, {})).status).toBe(403)
    expect((await Activity.findById(others._id)).status).toBe('open')
    expect((await patch(ctx, 'member', `/activities/${mine._id}/toggle-status`, {})).status).toBe(200)
    const alien = await make(theirs)
    expect((await patch(ctx, 'owner', `/activities/${alien._id}/toggle-status`, {})).status).toBe(404)
    expect((await patch(ctx, 'owner', '/activities/64b7f0f0f0f0f0f0f0f0f0f0/toggle-status', {})).status).toBe(404)
    expect((await Activity.findById(alien._id)).status).toBe('open')
  })

  it('an end before the stored start (or a start after the stored end) is refused in words, both ways', async () => {
    const ctx = await seedOrg('Range')
    const event = await make(ctx, 'owner', {
      type: 'meeting',
      startAt: new Date('2026-06-10T10:00:00Z'),
      endAt: new Date('2026-06-10T11:00:00Z'),
    })
    const early = await patch(ctx, 'owner', `/activities/${event._id}`, { endAt: '2026-06-10T09:00:00Z' })
    expect(early.status).toBe(400)
    expect(early.body.error.message).toBe('endAt: must not be before startAt')
    expect(early.body.error.code).toBe('VALIDATION_ERROR')
    const late = await patch(ctx, 'owner', `/activities/${event._id}`, { startAt: '2026-06-10T12:00:00Z' })
    expect(late.status).toBe(400)
    const ok = await patch(ctx, 'owner', `/activities/${event._id}`, { endAt: '2026-06-10T12:00:00Z' })
    expect(ok.status).toBe(200)
    const both = await patch(ctx, 'owner', `/activities/${event._id}`, {
      startAt: '2026-06-11T10:00:00Z',
      endAt: '2026-06-11T11:00:00Z',
    })
    expect(both.status).toBe(200)
    const none = await patch(ctx, 'owner', `/activities/${event._id}`, { title: 'Renamed' })
    expect(none.status).toBe(200)
  })

  it('lists the tasks linked to one record, and only those', async () => {
    const ctx = await seedOrg('Linked list')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const other = await makeRecord('leads', ctx.org, ctx.users.owner)
    await make(ctx, 'owner', { title: 'On lead', linkedTo: { entityType: 'lead', entityId: lead._id } })
    await make(ctx, 'owner', { title: 'On other', linkedTo: { entityType: 'lead', entityId: other._id } })
    const res = await get(ctx, 'owner', `/activities?entityType=lead&entityId=${lead._id}`)
    expect(res.body.data.map((a) => a.title)).toEqual(['On lead'])
  })
})

describe('notes', () => {
  it('the audit entry quotes the first 40 characters of a long note, and all of a short one', async () => {
    const ctx = await seedOrg('Note words')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const long = 'x'.repeat(60)
    await post(ctx, 'owner', '/notes', { entityType: 'lead', entityId: String(lead._id), body: long })
    await post(ctx, 'owner', '/notes', { entityType: 'lead', entityId: String(lead._id), body: 'short note' })
    const messages = (await ActivityLog.find({ orgId: ctx.org._id, entityType: 'note' }).sort({ createdAt: 1 })).map(
      (e) => e.message,
    )
    expect(messages).toEqual([`Created note "${'x'.repeat(40)}…" on a lead`, 'Created note "short note" on a lead'])
  })

  it("a note cannot be attached to another org's record, and a removed author is still named", async () => {
    const ctx = await seedOrg('Note refs')
    const theirs = await seedOrg('Note theirs')
    const alien = await makeRecord('leads', theirs.org, theirs.users.owner)
    const refused = await post(ctx, 'owner', '/notes', {
      entityType: 'lead',
      entityId: String(alien._id),
      body: 'sneaky',
    })
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(refused.body.error.message).toContain('entityId')
    expect(await Note.countDocuments({ orgId: ctx.org._id })).toBe(0)

    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const made = await post(ctx, 'member', '/notes', {
      entityType: 'lead',
      entityId: String(lead._id),
      body: 'by a member',
    })
    expect(made.status).toBe(201)
    const gone = await request(app).delete(`${api}/org/members/${ctx.users.member._id}`).set(bearer(ctx.tokens.owner))
    expect(gone.status).toBe(200)
    const list = await get(ctx, 'owner', `/notes?entityType=lead&entityId=${lead._id}`)
    expect(list.body.data[0].authorId).toEqual({ name: ctx.users.member.name, removed: true })
    expect(list.body.data[0]).not.toHaveProperty('authorName')
    const one = await get(ctx, 'owner', `/notes/${made.body.data._id}`)
    expect(one.body.data.authorId).toEqual({ name: ctx.users.member.name, removed: true })
    const live = await post(ctx, 'owner', '/notes', {
      entityType: 'lead',
      entityId: String(lead._id),
      body: 'by the owner',
    })
    const liveOne = await get(ctx, 'owner', `/notes/${live.body.data._id}`)
    expect(liveOne.body.data.authorId).toMatchObject({ name: ctx.users.owner.name })
    expect(liveOne.body.data.authorId).not.toHaveProperty('removed')
  })
})

describe('what an activity and a note may point at, and what they say', () => {
  it("an activity linked to another org's record is refused naming the field; its own org's is kept; the audit entry says what it was", async () => {
    const ctx = await seedOrg('Activity links')
    const theirs = await seedOrg('Activity theirs')
    const alien = await makeRecord('leads', theirs.org, theirs.users.owner)
    const mine = await makeRecord('leads', ctx.org, ctx.users.owner)
    const refused = await post(ctx, 'owner', '/activities', {
      type: 'task',
      title: 'Sneaky',
      linkedTo: { entityType: 'lead', entityId: String(alien._id) },
    })
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(refused.body.error.message).toContain('linkedTo.entityId')
    expect(await Activity.countDocuments({ orgId: ctx.org._id })).toBe(0)
    const ok = await post(ctx, 'owner', '/activities', {
      type: 'task',
      title: 'Call Ana',
      linkedTo: { entityType: 'lead', entityId: String(mine._id) },
    })
    expect(ok.status).toBe(201)
    const free = await post(ctx, 'owner', '/activities', { type: 'task', title: 'Free task' })
    expect(free.status).toBe(201)
    expect(
      (
        await ActivityLog.findOne({ orgId: ctx.org._id, entityType: 'activity', action: 'create' }).sort({
          createdAt: 1,
        })
      ).message,
    ).toBe('Created task "Call Ana"')
  })

  it('a member reads the whole org activities, not only their own (read is org-wide)', async () => {
    const ctx = await seedOrg('Member reads')
    await Activity.create({
      orgId: ctx.org._id,
      type: 'task',
      title: 'Manager task',
      assigneeId: ctx.users.manager._id,
    })
    await Activity.create({ orgId: ctx.org._id, type: 'task', title: 'Member task', assigneeId: ctx.users.member._id })
    const res = await get(ctx, 'member', '/activities')
    expect(res.body.data.map((x) => x.title).sort()).toEqual(['Manager task', 'Member task'])
  })

  it('a list names the assignee and nothing else about them', async () => {
    const ctx = await seedOrg('Assignee fields')
    await Activity.create({ orgId: ctx.org._id, type: 'task', title: 'T', assigneeId: ctx.users.member._id })
    const res = await get(ctx, 'owner', '/activities')
    expect(res.body.data[0].assigneeId).toEqual({ _id: String(ctx.users.member._id), name: ctx.users.member.name })
  })

  it('a time-range edit of an activity that is not there or not yours is a 404, not a crash', async () => {
    const ctx = await seedOrg('Range 404')
    const theirs = await seedOrg('Range theirs')
    const alien = await Activity.create({
      orgId: theirs.org._id,
      type: 'meeting',
      title: 'A',
      assigneeId: theirs.users.owner._id,
      startAt: new Date(),
      endAt: new Date(Date.now() + 3600000),
    })
    expect(
      (await patch(ctx, 'owner', '/activities/64b7f0f0f0f0f0f0f0f0f0f0', { endAt: '2030-01-01T00:00:00Z' })).status,
    ).toBe(404)
    expect((await patch(ctx, 'owner', `/activities/${alien._id}`, { endAt: '2030-01-01T00:00:00Z' })).status).toBe(404)
    expect(
      (await patch(ctx, 'owner', '/activities/64b7f0f0f0f0f0f0f0f0f0f0', { startAt: '2030-01-01T00:00:00Z' })).status,
    ).toBe(404)
    expect((await patch(ctx, 'owner', `/activities/${alien._id}`, { startAt: '2030-01-01T00:00:00Z' })).status).toBe(
      404,
    )
  })

  it('a note of exactly 40 characters is quoted whole; a note can be edited without naming its record again', async () => {
    const ctx = await seedOrg('Note 40')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const forty = 'y'.repeat(40)
    const made = await post(ctx, 'owner', '/notes', { entityType: 'lead', entityId: String(lead._id), body: forty })
    expect(made.status).toBe(201)
    expect((await ActivityLog.findOne({ orgId: ctx.org._id, entityType: 'note' })).message).toBe(
      `Created note "${forty}" on a lead`,
    )
    expect((await patch(ctx, 'owner', `/notes/${made.body.data._id}`, { body: 'changed' })).status).toBe(200)
  })

  it('a note whose author is gone and was never named shows no author, not an invented one', async () => {
    const ctx = await seedOrg('Note legacy')
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const legacy = await Note.create({
      orgId: ctx.org._id,
      entityType: 'lead',
      entityId: lead._id,
      body: 'old',
      authorId: new (await import('mongoose')).default.Types.ObjectId(),
    })
    const res = await get(ctx, 'owner', `/notes/${legacy._id}`)
    expect(res.body.data.authorId ?? null).toBeNull()
  })
})
