// @ts-check
// Reads of the user's agent proposals for the chat cards.
import AgentAction from '../models/AgentAction.js'
import { proposalDetails } from './agentProposalView.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

/**
 * The actions of a thread's messages, for a reload: state and summary only.
 * @param {AuthUser} actor
 * @param {unknown[]} ids
 * @returns {Promise<{ id: string, tool: string, summary: string, details: import('./agentProposalView.js').Detail[], state: string, expiresAt: Date }[]>}
 */
export async function actionsByIds(actor, ids) {
  if (!ids.length) return []
  const rows = await AgentAction.find({ _id: { $in: ids }, orgId: actor.orgId, userId: actor.id }).lean()
  const now = Date.now()
  return rows.map((a) => ({
    id: String(a._id),
    tool: a.tool,
    summary: a.summary,
    details: proposalDetails(a),
    // A row left in `confirming` by the old code reads as failed (confirm settles it on the next click). A pending one
    // past its time reads as expired, so the card does not offer a confirm that would answer 410.
    state:
      a.state === 'pending' && a.expiresAt.getTime() <= now ? 'expired' : a.state === 'confirming' ? 'failed' : a.state,
    expiresAt: a.expiresAt,
  }))
}
