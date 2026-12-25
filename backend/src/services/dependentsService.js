// @ts-check
// What a delete of a lead, deal, contact or company takes with it: the notes and activities that point at it (audit R2-01),
// and the references other records hold to it are cleared (referenceCleanupService).
// Run inside the delete's transaction, so either all of it goes or none; each note also gets a search-index delete, so the
// chat can no longer retrieve or cite it.
import Activity from '../models/Activity.js'
import Note from '../models/Note.js'
import { enqueueIndex } from './ragIndexService.js'
import { unlinkReferences } from './referenceCleanupService.js'

/** @typedef {'lead' | 'contact' | 'company' | 'deal'} ParentType */

/**
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {ParentType} entityType
 * @param {string | import('mongoose').Types.ObjectId} entityId
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<{ notes: number, activities: number, unlinked: Record<string, number> }>} How many were removed, and how many
 *   records that pointed at it were unlinked (referenceCleanupService).
 */
export async function removeDependents(orgId, entityType, entityId, session) {
  const notes = await Note.find({ orgId, entityType, entityId }, { _id: 1 }, { session }).lean()
  if (notes.length) {
    await Note.deleteMany({ _id: { $in: notes.map((n) => n._id) }, orgId }, { session })
    for (const note of notes) await enqueueIndex(orgId, 'note', note._id, 'delete', { session })
  }
  const activities = await Activity.deleteMany(
    { orgId, 'linkedTo.entityType': entityType, 'linkedTo.entityId': entityId },
    { session },
  )
  const unlinked = await unlinkReferences(orgId, entityType, entityId, session)
  return { notes: notes.length, activities: activities.deletedCount, unlinked }
}
