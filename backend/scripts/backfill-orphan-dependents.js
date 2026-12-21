// Removes the notes and linked activities whose lead, deal, contact or company no longer exists (they were left behind
// by deletes made before a delete took them along, audit R2-01), and queues a search-index delete for each note so the
// chat stops citing it. A record that exists is never touched; an activity with no link is never touched.
// Per org and record type, one transaction. Reads AI_ENABLED like the API: with it off no index job is queued.
// Usage (from backend/): node scripts/backfill-orphan-dependents.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-orphan-dependents.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Note from '../src/models/Note.js'
import { enqueueIndex } from '../src/services/ragIndexService.js'

const PARENTS = { lead: Lead, deal: Deal, contact: Contact, company: Company }

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, notes: number, activities: number }>} What has (apply) or would (dry run) go.
 */
export async function backfillOrphanDependents({ apply = false } = {}) {
  let notes = 0
  let activities = 0
  for (const [entityType, Parent] of Object.entries(PARENTS)) {
    // Every (org, record) pair that notes or activities point at, and which of those records still exist.
    const noteRefs = await Note.collection
      .aggregate([{ $match: { entityType } }, { $group: { _id: { orgId: '$orgId', entityId: '$entityId' } } }])
      .toArray()
    const actRefs = await Activity.collection
      .aggregate([
        { $match: { 'linkedTo.entityType': entityType } },
        { $group: { _id: { orgId: '$orgId', entityId: '$linkedTo.entityId' } } },
      ])
      .toArray()
    const refs = new Map([...noteRefs, ...actRefs].map((r) => [`${r._id.orgId}:${r._id.entityId}`, r._id]))
    if (!refs.size) continue
    const live = new Set(
      (
        await Parent.collection
          .find({ _id: { $in: [...refs.values()].map((r) => r.entityId) } }, { projection: { orgId: 1 } })
          .toArray()
      ).map((d) => `${d.orgId}:${d._id}`),
    )
    const orphans = [...refs.values()].filter((r) => !live.has(`${r.orgId}:${r.entityId}`))
    for (const { orgId, entityId } of orphans) {
      const orphanNotes = await Note.collection
        .find({ orgId, entityType, entityId }, { projection: { _id: 1 } })
        .toArray()
      const orphanActivities = await Activity.collection.countDocuments({
        orgId,
        'linkedTo.entityType': entityType,
        'linkedTo.entityId': entityId,
      })
      notes += orphanNotes.length
      activities += orphanActivities
      if (!apply) continue
      await Note.db.transaction(async (session) => {
        await Note.collection.deleteMany({ _id: { $in: orphanNotes.map((n) => n._id) }, orgId }, { session })
        for (const n of orphanNotes) await enqueueIndex(orgId, 'note', n._id, 'delete', { session })
        await Activity.collection.deleteMany(
          { orgId, 'linkedTo.entityType': entityType, 'linkedTo.entityId': entityId },
          { session },
        )
      })
    }
  }
  return { apply, notes, activities }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { notes, activities } = await backfillOrphanDependents({ apply })
  if (!notes && !activities) console.log('no note or activity points at a record that is gone')
  else if (apply) console.log(`removed ${notes} orphaned note(s) and ${activities} orphaned activity(ies)`)
  else
    console.log(
      `dry run: ${notes} note(s) and ${activities} activity(ies) would go. Run with --apply to make the change.`,
    )
  await mongoose.disconnect()
}
