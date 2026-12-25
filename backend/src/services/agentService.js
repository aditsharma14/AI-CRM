// @ts-check
// The chat agent. The AI service plans one step at a time; this file is the loop that runs the tools it asks for as the
// signed-in user (agentToolsService.js), feeds the results back, and ends with an answer. Writes are never run here:
// a write tool only creates a pending AgentAction, and `confirm` runs it later, as whoever confirms it, through the
// normal services. The AI service never touches MongoDB (ADR 0014); it sees only the minimal results this file sends.
import { env } from '../config/index.js'
import AgentAction from '../models/AgentAction.js'
import { AgentCall } from '../models/Chat.js'
import { stepResponse } from '../schemas/agent.js'
import { AppError, notFound } from '../utils/http.js'
import { hasPermission } from '../utils/permissions.js'
import { proposalDetails } from './agentProposalView.js'
import { executeAction, RefTable, runTool } from './agentToolsService.js'
import * as aiProxy from './aiProxyService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ event: string, data: Record<string, unknown> }} Frame */

export const AGENT_STEPS_PER_USER_HOUR = 150
export const AGENT_STEPS_PER_ORG_HOUR = 500
const HOUR_MS = 3_600_000
const PLAIN_STOP = 'I could not finish that. Please try again, or ask in a different way.'

/**
 * Counts one planning step against the user's and the org's hourly limits (insert, then count, like the chat's message
 * limit). Returns false at the limit instead of throwing: the loop then ends with a plain answer.
 * @param {AuthUser} actor
 * @returns {Promise<boolean>}
 */
export async function reserveStep(actor) {
  const now = new Date()
  const since = new Date(now.getTime() - HOUR_MS)
  const row = await AgentCall.create({ orgId: actor.orgId, userId: actor.id, at: now })
  const [user, org] = await Promise.all([
    AgentCall.countDocuments({ orgId: actor.orgId, userId: actor.id, at: { $gt: since } }),
    AgentCall.countDocuments({ orgId: actor.orgId, at: { $gt: since } }),
  ])
  if (user <= AGENT_STEPS_PER_USER_HOUR && org <= AGENT_STEPS_PER_ORG_HOUR) return true
  await AgentCall.deleteOne({ _id: row._id })
  return false
}

/**
 * @param {string} text
 * @returns {Generator<string>}
 */
function* words(text) {
  for (const piece of text.match(/\S+\s*/g) ?? []) yield piece
}

/**
 * Citations: the `[n]` markers in the answer, as the refs the tools handed out. chatService re-checks that each record
 * exists in the org before anyone sees it.
 * @param {string} text
 * @param {RefTable} refs
 * @returns {{ n: number, recordType: string, recordId: string, title: string }[]}
 */
function citationsOf(text, refs) {
  const wanted = [...new Set([...text.matchAll(/\[(\d{1,5})\]/g)].map((m) => Number(m[1])))]
  return wanted.flatMap((n) => {
    const row = refs.get(n)
    return row ? [{ n, recordType: row.type, recordId: row.id, title: row.title }] : []
  })
}

/**
 * @typedef {object} RunOptions
 * @property {string} question
 * @property {{ role: string, content: string }[]} history
 * @property {AbortSignal} signal
 * @property {import('mongoose').Types.ObjectId} [threadId]
 * @property {import('./aiBriefService.js').Log} log
 */

/**
 * One chat turn through the agent: frames `meta`, `step`*, `proposal`*, `token`*, `citations`, `done`. When the model
 * needs no tool on its first step (or the AI cannot plan at all), the only frame is `fallback`: the chat answers from
 * retrieval instead.
 * @param {AuthUser} actor
 * @param {RunOptions} options
 * @returns {AsyncGenerator<Frame>}
 */
export async function* runAgent(actor, { question, history, signal, threadId, log }) {
  const refs = new RefTable()
  /** @type {Record<string, unknown>[]} */
  const observations = []
  /** @type {string[]} */
  const proposed = []
  const ctx = { refs, threadId, ttlMs: env.agentActionTtlMs, proposed }
  const canWrite = hasPermission(actor.role, 'crm', 'write')
  const started = Date.now()
  let tokens = 0
  let step = 1
  let reserved = true // startChat reserved the first step before the stream began

  while (true) {
    const mustAnswer =
      step > env.agentMaxSteps || tokens >= env.agentTokenBudget || Date.now() - started >= env.agentTurnTimeoutMs
    if (!reserved && !(await reserveStep(actor))) return yield* plain(PLAIN_STOP)
    reserved = false

    /** @type {import('zod').infer<typeof stepResponse>} */
    let plan
    try {
      const raw = await aiProxy.agentStep(
        { orgId: String(actor.orgId), question, history, observations, step, mustAnswer, canWrite },
        signal,
      )
      const parsed = stepResponse.safeParse(raw)
      if (!parsed.success) throw aiProxy.aiBadOutput('The AI gave an answer we could not use.')
      plan = parsed.data
    } catch (err) {
      log.warn({ err, step }, 'agent: planning step failed')
      if (step === 1) return yield { event: 'fallback', data: {} }
      return yield* plain(PLAIN_STOP)
    }
    tokens += plan.usage.inputTokens + plan.usage.outputTokens
    if (plan.kind === 'answer' && step === 1 && observations.length === 0) return yield { event: 'fallback', data: {} }
    if (step === 1)
      yield {
        event: 'meta',
        data: { answered: true, agent: true, promptVersion: plan.promptVersion ?? 'agent/1', model: plan.model },
      }

    if (plan.kind === 'answer') {
      yield* answer(plan.text, refs)
      return
    }
    if (mustAnswer) return yield* plain(PLAIN_STOP)

    for (const call of plan.calls.slice(0, 3)) {
      yield { event: 'step', data: { id: call.id, name: call.name, status: 'running' } }
      const before = proposed.length
      const outcome = await runTool(actor, ctx, call)
      observations.push({
        callId: call.id,
        tool: call.name,
        ok: outcome.ok,
        ...(outcome.ok ? { result: outcome.result } : { error: outcome.error }),
      })
      yield {
        event: 'step',
        data: {
          id: call.id,
          name: call.name,
          status: outcome.ok ? (proposed.length > before ? 'proposed' : 'ok') : 'error',
          ...(outcome.ok ? {} : { message: outcome.error }),
        },
      }
      for (const actionId of proposed.slice(before)) {
        const action = await AgentAction.findOne({ _id: actionId, orgId: actor.orgId, userId: actor.id }).lean()
        if (action)
          yield {
            event: 'proposal',
            data: {
              id: String(action._id),
              tool: action.tool,
              summary: action.summary,
              details: proposalDetails(action),
              state: action.state,
              expiresAt: action.expiresAt,
            },
          }
      }
    }
    step += 1
  }
}

/**
 * @param {string} text
 * @param {RefTable} refs
 * @returns {Generator<Frame>}
 */
function* answer(text, refs) {
  for (const piece of words(text)) yield { event: 'token', data: { text: piece } }
  yield { event: 'citations', data: { citations: citationsOf(text, refs) } }
  yield { event: 'done', data: { answered: true } }
}

/**
 * @param {string} text
 * @returns {Generator<Frame>}
 */
function* plain(text) {
  for (const piece of words(text)) yield { event: 'token', data: { text: piece } }
  yield { event: 'citations', data: { citations: [] } }
  yield { event: 'done', data: { answered: true } }
}

// ---- confirm and reject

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

export { actionsByIds } from './agentActionQueries.js'
