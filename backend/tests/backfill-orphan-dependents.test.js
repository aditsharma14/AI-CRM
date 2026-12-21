// scripts/backfill-orphan-dependents.js: notes and linked activities whose lead, deal, contact or company is gone (deleted
// before a delete took them along, audit R2-01) are removed, each note with a search-index delete; dry run by default;
// idempotent; records that still exist keep everything.
import mongoose from 'mongoose'
import { beforeAll, describe, expect, it } from 'vitest'

import { backfillOrphanDependents } from '../scripts/backfill-orphan-dependents.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import Note from '../src/models/Note.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { makeRecord, seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId
let ctx

beforeAll(async () => {
  ctx = await seedOrg('Orphan dependents')
  await RagIndexJob.syncIndexes()
  env.aiEnabled = true
})

const note = (entityType, entityId) =>
  Note.collection.insertOne({
    _id: new oid(),
    orgId: ctx.org._id,
    entityType,
    entityId,
    body: 'orphan?',
    authorId: ctx.users.owner._id,
  })
const activity = (entityType, entityId) =>
  Activity.collection.insertOne({
    _id: new oid(),
    orgId: ctx.org._id,
    type: 'task',
    title: 'orphan?',
    assigneeId: ctx.users.owner._id,
    linkedTo: { entityType, entityId },
  })

describe('backfillOrphanDependents', () => {
  it('a dry run reports and changes nothing; --apply removes only the orphans, then a second run finds none', async () => {
    const live = await makeRecord('deals', ctx.org, ctx.users.owner)
    const gone = new oid()
    await note('deal', live._id)
    await activity('deal', live._id)
    const orphanNotes = [(await note('lead', gone)).insertedId, (await note('company', new oid())).insertedId]
    await activity('contact', new oid())
    await Activity.collection.insertOne({
      _id: new oid(),
      orgId: ctx.org._id,
      type: 'task',
      title: 'unlinked task',
      assigneeId: ctx.users.owner._id,
    })
    await RagIndexJob.deleteMany({})

    const dry = await backfillOrphanDependents({ apply: false })
    expect(dry).toMatchObject({ apply: false, notes: 2, activities: 1 })
    expect(await Note.countDocuments({ _id: { $in: orphanNotes } })).toBe(2)
    expect(await RagIndexJob.countDocuments({})).toBe(0)

    const applied = await backfillOrphanDependents({ apply: true })
    expect(applied).toMatchObject({ apply: true, notes: 2, activities: 1 })
    expect(await Note.countDocuments({ _id: { $in: orphanNotes } })).toBe(0)
    expect(await Note.countDocuments({ entityId: live._id })).toBe(1)
    expect(await Activity.countDocuments({ 'linkedTo.entityId': live._id })).toBe(1)
    expect(await Activity.countDocuments({ title: 'unlinked task' })).toBe(1)
    const jobs = await RagIndexJob.find({ recordType: 'note', kind: 'delete' }).lean()
    expect(jobs.map((j) => String(j.recordId)).sort()).toEqual(orphanNotes.map(String).sort())

    expect(await backfillOrphanDependents({ apply: true })).toMatchObject({ notes: 0, activities: 0 })
  })
})
