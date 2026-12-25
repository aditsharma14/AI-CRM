// @ts-check
// The records a member owns (a lead, deal, contact or company by `ownerId`, an activity by `assigneeId`), and the one move
// that hands them to someone else when the member is removed (plan 80 D6, ADR 0040). A note's author is not owned: who wrote
// it is a fact and stays.
import Activity from '../models/Activity.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { ownerField } from '../policies/ownership.js'
import { badRequest } from '../utils/http.js'

/** The owned types: the key counts them in the API, `label` words them in the audit entry. */
const OWNED = /** @type {const} */ ([
  { key: 'leads', model: Lead, resource: 'lead', one: 'lead', many: 'leads' },
  { key: 'deals', model: Deal, resource: 'deal', one: 'deal', many: 'deals' },
  { key: 'contacts', model: Contact, resource: 'contact', one: 'contact', many: 'contacts' },
  { key: 'companies', model: Company, resource: 'company', one: 'company', many: 'companies' },
  { key: 'activities', model: Activity, resource: 'activity', one: 'task', many: 'tasks' },
])

/** @typedef {{ leads: number, deals: number, contacts: number, companies: number, activities: number }} OwnedCounts */

/**
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @returns {Promise<OwnedCounts>} How many records of each type the member owns, for the removal dialog.
 */
export async function countOwned(orgId, userId) {
  const counts = /** @type {OwnedCounts} */ ({ leads: 0, deals: 0, contacts: 0, companies: 0, activities: 0 })
  for (const { key, model, resource } of OWNED)
    counts[key] = await /** @type {import('mongoose').Model<unknown>} */ (model).countDocuments({
      orgId,
      [ownerField(resource)]: userId,
    })
  return counts
}

/**
 * Who may receive a removed member's records: a member of the org other than the one removed. The row is written (not only
 * read) in the removal's transaction, so a removal of the new owner at the same moment conflicts with this one instead of
 * passing it unseen (the same lock as `assertActorStillMay`, D11).
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {string} removedId
 * @param {string} targetId
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<string>} Their name, for the audit entry.
 * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER
 */
export async function lockNewOwner(orgId, removedId, targetId, session) {
  const target = String(targetId)
  const refuse = () => badRequest('The new owner must be another member of your organization.', 'INVALID_OWNER')
  if (target === String(removedId)) throw refuse()
  const user = await User.findOneAndUpdate(
    { _id: target, orgId },
    { $set: { updatedAt: new Date() } },
    { session, projection: { name: 1 } },
  )
  if (!user) throw refuse()
  return user.name
}

/**
 * Moves every owned record of `fromId` to `toId` and takes `fromId` out of the teams, in the caller's transaction. One audit
 * entry covers it (the caller's): no outbox event or log entry per record, which is documented in ADR 0040.
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {string | import('mongoose').Types.ObjectId} fromId
 * @param {string | import('mongoose').Types.ObjectId} toId
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<OwnedCounts & { teams: number }>}
 */
export async function reassignOwned(orgId, fromId, toId, session) {
  const moved = /** @type {OwnedCounts & { teams: number }} */ ({
    leads: 0,
    deals: 0,
    contacts: 0,
    companies: 0,
    activities: 0,
    teams: 0,
  })
  for (const { key, model, resource } of OWNED) {
    const field = ownerField(resource)
    const res = await /** @type {import('mongoose').Model<unknown>} */ (model).updateMany(
      { orgId, [field]: fromId },
      { $set: { [field]: toId } },
      { session },
    )
    moved[key] = res.modifiedCount
  }
  const teams = await Organization.updateOne(
    { _id: orgId, 'teams.memberIds': fromId },
    { $pull: { 'teams.$[].memberIds': fromId } },
    { session },
  )
  moved.teams = teams.modifiedCount
  return moved
}

/**
 * @param {OwnedCounts} counts
 * @returns {string} "moved 1 lead, 2 deals to Ana", or an empty string when nothing moved.
 */
export function describeMoved(counts) {
  const parts = OWNED.filter(({ key }) => counts[key] > 0).map(
    ({ key, one, many }) => `${counts[key]} ${counts[key] === 1 ? one : many}`,
  )
  return parts.length ? `moved ${parts.join(', ')}` : ''
}
