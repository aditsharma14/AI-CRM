// Deleting a lead, deal, contact or company also deletes its notes and linked activities, in the same transaction, and
// queues a search-index delete for each note, so the chat can no longer cite them (audit R2-01).
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const saved = { aiEnabled: env.aiEnabled }
let a, b

beforeAll(async () => {
  a = await seedOrg('Cascade A')
  b = await seedOrg('Cascade B')
  await RagIndexJob.syncIndexes()
})
beforeEach(async () => {
  env.aiEnabled = true
  await RagIndexJob.deleteMany({})
})
afterEach(() => {
  env.aiEnabled = saved.aiEnabled
  vi.restoreAllMocks()
})

const KINDS = [
  ['lead', 'leads'],
  ['deal', 'deals'],
  ['contact', 'contacts'],
  ['company', 'companies'],
]
const as = (ctx) => bearer(ctx.tokens.owner)

async function attach(ctx, entityType, entityId, n = 2) {
  const notes = await Note.create(
    Array.from({ length: n }, (_, i) => ({
      orgId: ctx.org._id,
      entityType,
      entityId,
      body: `note ${i} ${Date.now()}`,
      authorId: ctx.users.owner._id,
    })),
  )
  const activities = await Activity.create(
    Array.from({ length: n }, (_, i) => ({
      orgId: ctx.org._id,
      type: 'task',
      title: `task ${i}`,
      assigneeId: ctx.users.owner._id,
      linkedTo: { entityType, entityId },
    })),
  )
  return { notes, activities }
}

describe.each(KINDS)('deleting a %s', (entityType, path) => {
  it('removes its notes and linked activities, and queues an index delete for each note', async () => {
    const rec = await makeRecord(path, a.org, a.users.owner)
    const other = await makeRecord(path, a.org, a.users.owner)
    const mine = await attach(a, entityType, rec._id)
    const theirs = await attach(a, entityType, other._id, 1)
    await RagIndexJob.deleteMany({})

    const res = await request(app).delete(`/api/v1/${path}/${rec._id}`).set(as(a))
    expect(res.status).toBe(200)

    for (const [route, key] of [
      ['notes', 'entityId'],
      ['activities', 'entityId'],
    ]) {
      const list = await request(app).get(`/api/v1/${route}?entityType=${entityType}&${key}=${rec._id}`).set(as(a))
      expect(list.status).toBe(200)
      expect(list.body.data).toEqual([])
    }
    expect(await Note.countDocuments({ entityId: rec._id })).toBe(0)
    expect(await Activity.countDocuments({ 'linkedTo.entityId': rec._id })).toBe(0)
    // Another record's notes and activities stay.
    expect(await Note.countDocuments({ entityId: other._id })).toBe(theirs.notes.length)
    expect(await Activity.countDocuments({ 'linkedTo.entityId': other._id })).toBe(theirs.activities.length)
    // The chat can no longer find the notes: one index delete each.
    const jobs = await RagIndexJob.find({ recordType: 'note', kind: 'delete', state: 'queued' }).lean()
    expect(jobs.map((j) => String(j.recordId)).sort()).toEqual(mine.notes.map((n) => String(n._id)).sort())
    // The record's own audit entry is still written.
    expect(await ActivityLog.countDocuments({ orgId: a.org._id, entityId: rec._id, action: 'delete' })).toBe(1)
  })

  it("leaves another org's notes on a record with the same id alone", async () => {
    const rec = await makeRecord(path, a.org, a.users.owner)
    const foreign = await attach(b, entityType, rec._id, 1)
    await request(app).delete(`/api/v1/${path}/${rec._id}`).set(as(a))
    expect(await Note.countDocuments({ _id: foreign.notes[0]._id })).toBe(1)
    expect(await Activity.countDocuments({ _id: foreign.activities[0]._id })).toBe(1)
  })

  it('is all or nothing: a failed audit write keeps the record, its notes and its activities', async () => {
    const rec = await makeRecord(path, a.org, a.users.owner)
    await attach(a, entityType, rec._id, 1)
    const real = ActivityLog.create.bind(ActivityLog)
    vi.spyOn(ActivityLog, 'create').mockImplementation((docs, ...rest) =>
      Array.isArray(docs) && docs[0]?.action === 'delete'
        ? Promise.reject(new Error('simulated audit failure'))
        : real(docs, ...rest),
    )
    const res = await request(app).delete(`/api/v1/${path}/${rec._id}`).set(as(a))
    expect(res.status).toBe(500)
    vi.restoreAllMocks()
    expect(await Note.countDocuments({ entityId: rec._id })).toBe(1)
    expect(await Activity.countDocuments({ 'linkedTo.entityId': rec._id })).toBe(1)
    expect(await RagIndexJob.countDocuments({ recordType: 'note' })).toBe(0)
  })
})

it('a member who may not delete the record (403) deletes nothing of it', async () => {
  const lead = await makeRecord('leads', a.org, a.users.owner)
  await attach(a, 'lead', lead._id, 1)
  const res = await request(app).delete(`/api/v1/leads/${lead._id}`).set(bearer(a.tokens.member))
  expect(res.status).toBe(403)
  expect(await Note.countDocuments({ entityId: lead._id })).toBe(1)
  expect(new mongoose.Types.ObjectId(lead._id)).toBeTruthy()
})
