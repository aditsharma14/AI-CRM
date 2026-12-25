// @ts-check
// Confirming or rejecting an agent proposal. Confirm is ONE transaction (claim, write, `done`), so an action is either
// done with its record or not done with none (ADR 0025).
import AgentAction from '../models/AgentAction.js'
import { AppError, notFound } from '../utils/http.js'
import { proposalDetails } from './agentProposalView.js'
import { executeAction } from './agentToolsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */

const INTERRUPTED = {
  code: 'ACTION_INTERRUPTED',
  message: 'This change was interrupted. Check the record before trying again.',
}

/**
 * Why a claim on an action missed: another user's, another org's or an unknown id is a 404 (nothing to learn), a
 * resolved one is a 409, and one that waited too long is a 410. A row left in `confirming` by the code that ran before
 * confirm became one transaction is settled here as failed, and never run again: its write may have happened.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<AppError>}
 */
async function whyNotPending(actor, id) {
  const row = await AgentAction.findOne({ _id: id, orgId: actor.orgId, userId: actor.id }).lean()
  if (!row) return notFound('Action not found.')
  if (row.state === 'pending')
    return new AppError(410, 'ACTION_EXPIRED', 'This change expired. Ask again to get a new one.')
  if (row.state === 'confirming') {
    await AgentAction.updateOne(
      { _id: id, state: 'confirming' },
      { $set: { state: 'failed', resolvedAt: new Date(), error: INTERRUPTED } },
    )
    return new AppError(409, 'ACTION_NOT_PENDING', INTERRUPTED.message)
  }
  return new AppError(
    409,
    'ACTION_NOT_PENDING',
    `This change was already ${row.state === 'rejected' ? 'rejected' : 'handled'}.`,
  )
}

/**
 * The one atomic step out of `pending`: the proposer, in their org, before it expires. Two clicks race here and one wins.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {'confirming' | 'rejected'} to
 * @param {import('mongoose').ClientSession} [session]
 * @returns {Promise<import('mongoose').HydratedDocument<any> | null>}
 */
function claim(actor, id, to, session) {
  return AgentAction.findOneAndUpdate(
    { _id: id, orgId: actor.orgId, userId: actor.id, state: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { state: to, ...(to === 'rejected' ? { resolvedAt: new Date() } : {}) } },
    { returnDocument: 'after', session },
  )
}

/**
 * @param {import('mongoose').HydratedDocument<any>} a
 * @returns {Record<string, unknown>}
 */
const view = (a) => ({
  id: String(a._id),
  tool: a.tool,
  summary: a.summary,
  details: proposalDetails(a),
  state: a.state,
  expiresAt: a.expiresAt,
  result: a.result ? { recordType: a.result.recordType, recordId: String(a.result.recordId) } : null,
  error: a.error ?? null,
})

/**
 * Runs a confirmed proposal as the confirming user, in ONE transaction: the claim, the write (with its audit entry and
 * outbox event) and the `done` mark commit together or not at all. Everything is re-checked by the services at this
 * moment (a role or owner change since the proposal gives 403 or 404); the arguments are the frozen ones.
 * A crash or a connection error rolls everything back to `pending`, so the user can retry safely. A business refusal
 * (4xx) rolls back too, and the action is then marked failed, because retrying the same arguments cannot succeed.
 * Two confirms at once conflict: the loser reruns, finds the action no longer pending and gets the 409.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<Record<string, unknown>>}
 * @throws {AppError} 404, 409 ACTION_NOT_PENDING, 410 ACTION_EXPIRED, and whatever the service refuses with
 */
export async function confirm(actor, id) {
  let missed = false
  try {
    // Mongoose reruns the callback after a transient error, so it keeps no state besides `missed`, reset on each run.
    const done = await AgentAction.db.transaction(async (session) => {
      missed = false
      const claimed = await claim(actor, id, 'confirming', session)
      if (!claimed) {
        missed = true
        return null
      }
      const result = await executeAction(actor, claimed, { session })
      claimed.state = 'done'
      claimed.set({ result, resolvedAt: new Date() })
      await claimed.save({ session })
      return claimed
    })
    if (!done) throw await whyNotPending(actor, id)
    return view(done)
  } catch (err) {
    if (!missed && err instanceof AppError && err.status < 500) await markFailed(actor, id, err)
    throw err
  }
}

/**
 * After a rollback: a business refusal closes the action, but only if it is still waiting.
 * @param {AuthUser} actor
 * @param {string} id
 * @param {AppError} err
 * @returns {Promise<void>}
 */
async function markFailed(actor, id, err) {
  await AgentAction.updateOne(
    { _id: id, orgId: actor.orgId, userId: actor.id, state: 'pending' },
    {
      $set: { state: 'failed', resolvedAt: new Date(), error: { code: err.code, message: err.message.slice(0, 200) } },
    },
  )
}

/**
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<Record<string, unknown>>}
 */
export async function reject(actor, id) {
  const claimed = await claim(actor, id, 'rejected')
  if (!claimed) throw await whyNotPending(actor, id)
  return view(claimed)
}
