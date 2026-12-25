// @ts-check
// The org's own profile and its teams. Every change is an admin action, so it commits with its audit entry (audit R2-03).
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { assertReferencesInOrg, scopedPopulate } from '../policies/references.js'
import { notFound } from '../utils/http.js'
import { logAdmin } from './activityLogService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {InstanceType<typeof Organization>} OrgDoc */
/** @typedef {import('../utils/http.js').AppError} AppError */

/**
 * @param {AuthUser} actor
 * @param {import('../schemas/org.js').OrgProfileUpdateInput} input
 * @returns {Promise<OrgDoc>}
 * @throws {AppError} 404
 */
export async function updateOrgProfile(actor, { name, currency }) {
  // Only what was sent: a currency-only update must not blank the name.
  const set = Object.fromEntries(Object.entries({ name, currency }).filter(([, v]) => v !== undefined))
  return Organization.db.transaction(async (session) => {
    const org = await Organization.findByIdAndUpdate(actor.orgId, set, {
      returnDocument: 'after',
      runValidators: true,
      session,
    })
    if (!org) throw notFound('Organization not found.')
    await logAdmin(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action: 'org_update',
        entityType: 'org',
        entityId: actor.orgId,
        message: `Updated the organization profile (${Object.keys(set).join(', ') || 'nothing'})`,
      },
      { session },
    )
    return org
  })
}

/**
 * @param {string} orgId
 * @returns {Promise<OrgDoc['teams']>}
 * @throws {AppError} 404
 */
export async function listTeams(orgId) {
  const org = await Organization.findById(orgId)
    .select('teams')
    .populate(scopedPopulate({ path: 'teams.memberIds', select: 'name email' }, orgId))
  if (!org) throw notFound('Organization not found.')
  return org.teams
}

/**
 * @param {AuthUser} actor
 * @param {string} entityId
 * @param {string} action
 * @param {string} message
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
const logTeam = (actor, entityId, action, message, session) =>
  logAdmin({ orgId: actor.orgId, userId: actor.id, action, entityType: 'team', entityId, message }, { session })

/**
 * @param {AuthUser} actor
 * @param {string} name
 * @returns {Promise<OrgDoc['teams'][number] | undefined>} The new team.
 * @throws {AppError} 404
 */
export async function createTeam(actor, name) {
  return Organization.db.transaction(async (session) => {
    const org = await Organization.findByIdAndUpdate(
      actor.orgId,
      { $push: { teams: { name, memberIds: [] } } },
      { returnDocument: 'after', session },
    )
    if (!org) throw notFound('Organization not found.')
    const team = org.teams.at(-1)
    if (team) await logTeam(actor, String(team._id), 'team_create', `Created team "${name}"`, session)
    return team
  })
}

/**
 * @param {AuthUser} actor
 * @param {string} teamId
 * @param {import('../schemas/org.js').TeamUpdateInput} input
 * @returns {Promise<OrgDoc['teams'][number]>}
 * @throws {AppError} 400 VALIDATION_ERROR (a member outside the org), 404
 */
export async function updateTeam(actor, teamId, { name, memberIds }) {
  return Organization.db.transaction(async (session) => {
    // Written, not read, inside the transaction: removing one of these members meanwhile conflicts with this save.
    await assertReferencesInOrg(actor.orgId, [{ field: 'memberIds', model: User, ids: memberIds, lock: true }], {
      session,
    })
    const org = await Organization.findOne({ _id: actor.orgId, 'teams._id': teamId }).session(session)
    if (!org) throw notFound('Team not found.')
    const team = org.teams.id(teamId)
    // Unreachable — the query above only matches an org holding this team —
    // but it's what lets the checker know `team` isn't null.
    if (!team) throw notFound('Team not found.')
    if (name !== undefined) team.name = name
    if (memberIds !== undefined) team.set('memberIds', memberIds)
    await org.save({ session })
    await logTeam(actor, teamId, 'team_update', `Updated team "${team.name}"`, session)
    return team
  })
}

/**
 * @param {AuthUser} actor
 * @param {string} teamId
 * @returns {Promise<void>}
 * @throws {AppError} 404
 */
export async function deleteTeam(actor, teamId) {
  await Organization.db.transaction(async (session) => {
    // Matching on the team id too makes "no such team in this org" a miss
    // (404) in the same atomic write, instead of a silent no-op 200.
    const org = await Organization.findOneAndUpdate(
      { _id: actor.orgId, 'teams._id': teamId },
      { $pull: { teams: { _id: teamId } } },
      { session },
    )
    if (!org) throw notFound('Team not found.')
    const name = org.teams.id(teamId)?.name ?? 'a team'
    await logTeam(actor, teamId, 'team_delete', `Deleted team "${name}"`, session)
  })
}
