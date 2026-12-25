// Repairs the references that removals and deletes left dangling before they cleaned up after themselves (plan 80 D6-D9,
// ADR 0040), per org, in one transaction each:
//   - a lead, deal, contact, company or task owned by a user who no longer exists goes to the org's owner;
//   - a company id that no company has is cleared from leads, contacts and deals; a contact id that no contact has is pulled
//     from deals; a conversion pointer (lead -> deal, deal -> lead) to a record that is gone is cleared;
//   - a team member who no longer exists is pulled from the team.
// A note's author and the audit log's user are history and stay. A reference that is fine is never touched.
// Usage (from backend/): node scripts/backfill-dangling-references.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-dangling-references.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'

/** Which collections hold which reference, and what to do with a dead one. */
const OWNERS = [
  [Lead, 'ownerId'],
  [Deal, 'ownerId'],
  [Contact, 'ownerId'],
  [Company, 'ownerId'],
  [Activity, 'assigneeId'],
]
const CLEARS = [
  [Lead, 'companyId', Company],
  [Contact, 'companyId', Company],
  [Deal, 'companyId', Company],
  [Lead, 'convertedToDealId', Deal],
  [Deal, 'convertedFromLeadId', Lead],
]

/** The ids among `ids` that no document of `Target` in the org has. */
async function deadIds(Target, orgId, rawIds, session) {
  // A null is no reference, and `$in: [null]` would match every record that lacks the field.
  const ids = rawIds.filter((id) => id != null)
  if (!ids.length) return []
  const live = new Set(
    (await Target.collection.find({ orgId, _id: { $in: ids } }, { projection: { _id: 1 }, session }).toArray()).map(
      (d) => String(d._id),
    ),
  )
  return ids.filter((id) => !live.has(String(id)))
}

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, total: number, owners: number, cleared: number, contacts: number, teams: number, noOwner: number }>}
 */
export async function backfillDanglingReferences({ apply = false } = {}) {
  const r = { apply, total: 0, owners: 0, cleared: 0, contacts: 0, teams: 0, noOwner: 0 }
  for (const orgId of await Organization.collection.distinct('_id')) {
    await Organization.db.transaction(async (session) => {
      const org = await Organization.collection.findOne({ _id: orgId }, { session })
      const userIds = (await User.collection.find({ orgId }, { projection: { _id: 1 }, session }).toArray()).map(
        (u) => u._id,
      )
      const live = new Set(userIds.map(String))
      const ownerOk = org?.ownerId && live.has(String(org.ownerId))
      for (const [Model, field] of OWNERS) {
        const used = (await Model.collection.distinct(field, { orgId }, { session })).filter((id) => id != null)
        const dead = used.filter((id) => !live.has(String(id)))
        if (!dead.length) continue
        const count = await Model.collection.countDocuments({ orgId, [field]: { $in: dead } }, { session })
        if (!ownerOk) {
          r.noOwner += count
          continue
        }
        r.owners += count
        r.total += count
        if (apply)
          await Model.collection.updateMany(
            { orgId, [field]: { $in: dead } },
            { $set: { [field]: org.ownerId } },
            { session },
          )
      }
      for (const [Model, field, Target] of CLEARS) {
        const dead = await deadIds(
          Target,
          orgId,
          await Model.collection.distinct(field, { orgId }, { session }),
          session,
        )
        if (!dead.length) continue
        const count = await Model.collection.countDocuments({ orgId, [field]: { $in: dead } }, { session })
        r.cleared += count
        r.total += count
        if (apply)
          await Model.collection.updateMany({ orgId, [field]: { $in: dead } }, { $unset: { [field]: '' } }, { session })
      }
      const deadContacts = await deadIds(
        Contact,
        orgId,
        await Deal.collection.distinct('contactIds', { orgId }, { session }),
        session,
      )
      if (deadContacts.length) {
        const count = await Deal.collection.countDocuments({ orgId, contactIds: { $in: deadContacts } }, { session })
        r.contacts += count
        r.total += count
        if (apply)
          await Deal.collection.updateMany(
            { orgId, contactIds: { $in: deadContacts } },
            { $pull: { contactIds: { $in: deadContacts } } },
            { session },
          )
      }
      for (const [i, team] of (org?.teams ?? []).entries()) {
        const dead = (team.memberIds ?? []).filter((id) => !live.has(String(id)))
        if (!dead.length) continue
        r.teams += dead.length
        r.total += dead.length
        if (apply)
          await Organization.collection.updateOne(
            { _id: orgId },
            { $pull: { [`teams.${i}.memberIds`]: { $in: dead } } },
            { session },
          )
      }
    })
  }
  return r
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const r = await backfillDanglingReferences({ apply })
  if (!r.total && !r.noOwner) console.log('no reference points at a user, company, contact, lead or deal that is gone')
  else {
    const what = `${r.owners} owner(s) to the org owner, ${r.cleared} company/conversion id(s) cleared, ${r.contacts} deal(s) lost a dead contact, ${r.teams} dead team member(s)`
    console.log(apply ? `repaired: ${what}` : `dry run: would repair ${what}. Run with --apply.`)
    if (r.noOwner) console.log(`${r.noOwner} record(s) belong to a gone user in an org with no owner: left as they are`)
  }
  await mongoose.disconnect()
}
