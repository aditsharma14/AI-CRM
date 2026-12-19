// @ts-check
// The AI chat. Threads and messages belong to the user who started them (another user's thread, even in the same org,
// is a 404). A message is counted against the hourly limits when it is sent. The answer is streamed from the AI
// service to the browser as server-sent events; what is kept is the text that actually arrived, marked complete,
// aborted (the user left) or error (the AI failed or ran out of time). Citations are re-checked against the org's own
// records before anyone sees them: the AI service's word that a record exists is not enough.
import { env } from '../config/index.js'
import AgentAction from '../models/AgentAction.js'
import { ChatMessage, ChatThread } from '../models/Chat.js'
import { ChatFeedback } from '../models/ChatFeedback.js'
import { chatAnswers, chatFirstToken } from '../telemetry/metrics.js'
import { orgLabel, startSpan } from '../telemetry/tracing.js'
import { notFound } from '../utils/http.js'
import { reserveStep, runAgent } from './agentService.js'
import * as aiProxy from './aiProxyService.js'
import { countMessage, parseSse, threadTitle, verifyCitations } from './chatSupport.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ event: string, data: Record<string, unknown> }} Frame */
/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {{ _id: import('mongoose').Types.ObjectId, threadId: import('mongoose').Types.ObjectId, content: string, answered: boolean, status: string, createdAt: Date, citations?: { recordType?: string, recordId?: import('mongoose').Types.ObjectId }[] }} AnswerRow */

const HISTORY_TURNS = 6

/**
 * The thread's last two messages when they are `question` and an answer that did not complete.
 * @param {{ orgId: string, userId: string }} scope
 * @param {import('mongoose').Types.ObjectId} threadId
 * @param {string} question
 * @returns {Promise<{ asked: import('mongoose').Types.ObjectId, failed: import('mongoose').Types.ObjectId } | null>}
 */
async function lastFailedExchange(scope, threadId, question) {
  const [last, asked] = await ChatMessage.find({ ...scope, threadId })
    .sort({ createdAt: -1, _id: -1 })
    .limit(2)
    .lean()
  const failed = last?.role === 'assistant' && last.status !== 'complete'
  return failed && asked?.role === 'user' && asked.content === question ? { asked: asked._id, failed: last._id } : null
}

/**
 * Everything before the first byte of the stream: AI on, limits, the caller's thread, the saved question and the
 * open call to the AI service. Any failure here is an ordinary enveloped error, because no stream has started.
 * @param {AuthUser} actor
 * @param {import('../schemas/ai.js').ChatBody} body
 * @param {{ signal: AbortSignal, log: Log }} options `signal` aborts when the client goes away.
 * @returns {Promise<{ threadId: string, frames: AsyncGenerator<Frame> }>}
 * @throws {import('../utils/http.js').AppError} 404 for a thread that is not the caller's, 429, 503
 */
export async function startChat(actor, body, { signal, log }) {
  const startedAt = performance.now()
  // One deadline for the whole turn (planning steps, the retrieval fallback and the stream together), however many calls
  // it makes: a frozen AI service used to hold a chat open for about twice AI_TIMEOUT_MS. `signal` (the client's own) is still what tells a leaver from a timeout.
  const turnSignal = AbortSignal.any([signal, AbortSignal.timeout(env.aiTimeoutMs + aiProxy.ABORT_MARGIN_MS)])
  if (!env.aiEnabled) throw aiProxy.aiUnavailable('AI features are turned off for this workspace.')
  const scope = { orgId: actor.orgId, userId: actor.id }
  const thread = body.threadId ? await ChatThread.findOne({ _id: body.threadId, ...scope }) : null
  if (body.threadId && !thread) throw notFound('Thread not found.')
  await countMessage(actor)
  // A retry of the thread's last question (its answer failed or was stopped): that question is already saved, so it
  // is not saved or sent as history a second time, and the failed answer is replaced. Anything else is a new question.
  const retried = body.retry && thread ? await lastFailedExchange(scope, thread._id, body.message) : null
  const history = thread
    ? (
        await ChatMessage.find({
          ...scope,
          threadId: thread._id,
          status: 'complete',
          ...(retried ? { _id: { $ne: retried.asked } } : {}),
        })
          .sort({ createdAt: -1 })
          .limit(HISTORY_TURNS)
          .lean()
      )
        .reverse()
        .map((m) => ({ role: m.role, content: m.content }))
    : []
  const useAgent = env.agentEnabled
  // The agent plans first; its first planning step is counted (and refused with a 429) before the stream begins, so a
  // limit is an ordinary enveloped error. Without the agent, the retrieval answer is opened right here.
  if (useAgent && !(await reserveStep(actor)))
    throw aiProxy.aiRateLimited("You have reached this hour's limit of AI steps. Try again later.", null, 600)
  const upstream = useAgent
    ? null
    : await aiProxy.chatStream({ orgId: String(actor.orgId), question: body.message, history }, turnSignal)
  const live = thread ?? (await ChatThread.create({ ...scope, title: threadTitle(body.message) }))
  if (retried) {
    // After the AI answered the call, so a refusal (429, 503) leaves the failed answer where it was.
    await Promise.all([
      ChatMessage.deleteOne({ _id: retried.failed, ...scope }),
      ChatFeedback.deleteMany({ ...scope, messageId: retried.failed }),
    ])
  } else {
    await ChatMessage.create({ ...scope, threadId: live._id, role: 'user', content: body.message })
  }
  const span = startSpan('chat.stream', { 'nimbus.org': orgLabel(actor.orgId) })
  let firstTokenSeen = false
  /** @returns {AsyncGenerator<Frame>} What the AI side sent: retrieval frames, or the agent's (then the same frames). */
  async function* source() {
    if (!useAgent) {
      yield* parseSse(/** @type {ReadableStream<Uint8Array>} */ (/** @type {Response} */ (upstream).body))
      return
    }
    for await (const frame of runAgent(actor, {
      question: body.message,
      history,
      signal: turnSignal,
      threadId: live._id,
      log,
    })) {
      if (frame.event !== 'fallback') {
        yield frame
        continue
      }
      // No tool needed (or the agent could not plan): answer from the records, as the chat always did.
      const retrieval = await aiProxy.chatStream(
        { orgId: String(actor.orgId), question: body.message, history },
        turnSignal,
      )
      yield* parseSse(/** @type {ReadableStream<Uint8Array>} */ (retrieval.body))
      return
    }
  }

  /** @returns {AsyncGenerator<Frame>} */
  async function* frames() {
    let text = ''
    /** @type {'complete' | 'aborted' | 'error'} */
    let status = 'aborted'
    let answered = false
    /** @type {{ n: number, recordType: string, recordId: string, title: string }[]} */
    let citations = []
    /** @type {{ name: string, ok: boolean, summary?: string }[]} */
    const steps = []
    /** @type {string[]} */
    const proposals = []
    try {
      yield { event: 'thread', data: { threadId: String(live._id) } }
      for await (const frame of source()) {
        if (frame.event === 'step') {
          const { status, name, message } = /** @type {{ status?: string, name?: string, message?: string }} */ (
            frame.data
          )
          if (status && status !== 'running') {
            steps.push({
              name: String(name),
              ok: status !== 'error',
              ...(message ? { summary: String(message).slice(0, 200) } : {}),
            })
          }
          yield frame
        } else if (frame.event === 'proposal') {
          proposals.push(String(frame.data.id))
          yield frame
        } else if (frame.event === 'token' && typeof frame.data.text === 'string') {
          if (!firstTokenSeen) {
            firstTokenSeen = true
            const ttft = performance.now() - startedAt
            span.setAttribute('nimbus.ttft_ms', Math.round(ttft))
            chatFirstToken.observe(ttft / 1000)
          }
          text += frame.data.text
          yield frame
        } else if (frame.event === 'citations') {
          const { kept } = await verifyCitations(String(actor.orgId), frame.data.citations)
          citations = kept
          yield { event: 'citations', data: { citations: kept } }
        } else if (frame.event === 'done') {
          answered = frame.data.answered === true
          status = 'complete'
        } else if (frame.event === 'error') {
          status = 'error'
          yield { event: 'error', data: { code: 'AI_UNAVAILABLE', message: 'The AI could not finish this answer.' } }
        } else if (frame.event === 'meta') {
          yield frame
        }
      }
      if (status === 'aborted' && !signal.aborted) status = 'error' // the stream ended without a done frame
    } catch (err) {
      if (!signal.aborted) {
        status = 'error'
        const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
        yield {
          event: 'error',
          data: {
            code: 'AI_UNAVAILABLE',
            message: timedOut ? 'The AI took too long to answer.' : 'The AI service is not available right now.',
          },
        }
      }
    } finally {
      const saved = await ChatMessage.create({
        ...scope,
        threadId: live._id,
        role: 'assistant',
        content: text,
        citations,
        status,
        answered: status === 'complete' && answered,
        ...(steps.length ? { steps } : {}),
        ...(proposals.length ? { proposals } : {}),
      }).catch((err) => {
        log.error({ err }, 'chat: could not save the answer')
        return null
      })
      if (saved && proposals.length)
        await AgentAction.updateMany({ _id: { $in: proposals }, ...scope }, { $set: { messageId: saved._id } }).catch(
          () => null,
        )
      await ChatThread.updateOne({ _id: live._id, ...scope }, { $set: { updatedAt: new Date() } }).catch(() => null)
      const refused = status === 'complete' && !answered
      chatAnswers.inc({ status, refused: String(refused) })
      span.setAttribute('nimbus.status', status)
      span.setAttribute('nimbus.refused', refused)
      span.end()
      log.info(
        { event: 'chat_message', status, answered, citations: citations.length, chars: text.length },
        'chat message',
      )
      if (status === 'complete')
        yield { event: 'done', data: { messageId: saved ? String(saved._id) : null, answered } }
    }
  }
  return { threadId: String(live._id), frames: frames() }
}

export { CHAT_ORG_PER_HOUR, CHAT_USER_PER_HOUR, threadTitle, verifyCitations } from './chatSupport.js'
export { clearRating, deleteThread, getThread, listThreads, rateAnswer } from './chatThreadService.js'
