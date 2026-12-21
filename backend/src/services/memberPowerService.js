// @ts-check
// What a member planted with a power they no longer have: removing a member, or demoting one below a power, takes back the
// invites they issued, the webhooks they created, and (on removal) their queued imports and pending agent proposals, in the
// same transaction as the removal (audit R3-01, N4-01, ADR 0037).
import AgentAction from '../models/AgentAction.js'
import ImportJob from '../models/ImportJob.js'
import Organization from '../models/Organization.js'
import WebhookEndpoint from '../models/WebhookEndpoint.js'
import { hasPermission } from '../utils/permissions.js'

/** @typedef {{ invites: number, webhooks: number, imports: number, proposals: number }} Taken */

/**
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {import('../types/index.js').Role | null} newRole The role they keep, or null when they are removed.
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<Taken>} How many of each were taken back.
 */
export async function takeBackPower(orgId, userId, newRole, session) {
  const taken = { invites: 0, webhooks: 0, imports: 0, proposals: 0 }
  if (!newRole || !hasPermission(newRole, 'members', 'manage')) {
    const org = await Organization.findOneAndUpdate(
      { _id: orgId, 'inviteTokens.invitedBy': userId },
      { $pull: { inviteTokens: { invitedBy: userId } } },
      { session, returnDocument: 'before' },
    ).select('+inviteTokens')
    taken.invites = org?.inviteTokens.filter((i) => String(i.invitedBy) === String(userId)).length ?? 0
  }
  if (!newRole || !hasPermission(newRole, 'integrations', 'manage')) {
    const res = await WebhookEndpoint.updateMany(
      { orgId, createdBy: userId, active: true },
      {
        $set: {
          active: false,
          disabledAt: new Date(),
          disabledReason: newRole ? 'Its creator was demoted.' : 'Its creator was removed.',
        },
      },
      { session },
    )
    taken.webhooks = res.modifiedCount
  }
  if (!newRole) {
    // A running import is stopped by its worker, which looks the user up before every batch.
    const imports = await ImportJob.updateMany(
      { orgId, userId, state: { $in: ['uploaded', 'queued'] } },
      {
        $set: {
          state: 'failed',
          finishedAt: new Date(),
          error: { code: 'IMPORT_USER_GONE', message: 'The user who started this import was removed.' },
        },
        $unset: { csv: 1 },
      },
      { session },
    )
    taken.imports = imports.modifiedCount
    const proposals = await AgentAction.updateMany(
      { orgId, userId, state: 'pending' },
      { $set: { state: 'rejected', resolvedAt: new Date() } },
      { session },
    )
    taken.proposals = proposals.modifiedCount
  }
  return taken
}

/**
 * The tail of an audit message: what was taken back, or an empty string when nothing was.
 * @param {Taken} taken
 * @returns {string}
 */
export function describeTaken(taken) {
  const parts = [
    [taken.invites, 'pending invite'],
    [taken.webhooks, 'webhook'],
    [taken.imports, 'import'],
    [taken.proposals, 'agent proposal'],
  ]
    .filter(([n]) => Number(n) > 0)
    .map(([n, what]) => `${n} ${what}${n === 1 ? '' : 's'}`)
  return parts.length ? `; took back ${parts.join(', ')}` : ''
}
