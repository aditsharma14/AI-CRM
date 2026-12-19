// @ts-check
// The AI chat. Threads and messages belong to the user who started them (another user's thread, even in the same org,
// is a 404). A message is counted against the hourly limits when it is sent. The answer is streamed from the AI
// service to the browser as server-sent events; what is kept is the text that actually arrived, marked complete,
// aborted (the user left) or error (the AI failed or ran out of time). Citations are re-checked against the org's own
// records before anyone sees them: the AI service's word that a record exists is not enough.
import { env } from '../config/index.js'
import AgentAction from '../models/AgentAction.js'
import { ChatCall, ChatMessage, ChatThread } from '../models/Chat.js'
import { ChatFeedback } from '../models/ChatFeedback.js'
import { RAG_TYPES } from '../models/RagIndexJob.js'
import { chatAnswers, chatFirstToken } from '../telemetry/metrics.js'
import { orgLabel, startSpan } from '../telemetry/tracing.js'
import { isDemoActor } from '../utils/demo.js'
import { notFound } from '../utils/http.js'
import { cursorPaginate } from '../utils/queryBuilder.js'
import { actionsByIds, reserveStep, runAgent } from './agentService.js'
import * as aiProxy from './aiProxyService.js'
import { loadRecordDoc } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ event: string, data: Record<string, unknown> }} Frame */
/** @typedef {import('./aiBriefService.js').Log} Log */
/** @typedef {{ _id: import('mongoose').Types.ObjectId, threadId: import('mongoose').Types.ObjectId, content: string, answered: boolean, status: string, createdAt: Date, citations?: { recordType?: string, recordId?: import('mongoose').Types.ObjectId }[] }} AnswerRow */

export const CHAT_USER_PER_HOUR = 30
export const CHAT_ORG_PER_HOUR = 100
const HOUR_MS = 3_600_000
const HISTORY_TURNS = 6
const MAX_FRAME_BYTES = 256 * 1024

/**
 * Counts one message against the user's and the org's hourly limits: insert first, then count, so two processes
 * cannot both see room for one more.
 * @param {AuthUser} actor
 * @returns {Promise<void>}
 * @throws {aiProxy.AiError} 429 AI_RATE_LIMITED
 */
async function countMessage(actor) {
  const now = new Date()
  const since = new Date(now.getTime() - HOUR_MS)
  // A demo visitor spends the free AI tier too, so their limits are lower (ADR 0032).
  const demo = isDemoActor(actor)
  const userLimit = demo ? env.demoChatUserPerHour : CHAT_USER_PER_HOUR
  const orgLimit = demo ? env.demoChatOrgPerHour : CHAT_ORG_PER_HOUR
  const row = await ChatCall.create({ orgId: actor.orgId, userId: actor.id, at: now })
  const [user, org] = await Promise.all([
    ChatCall.countDocuments({ orgId: actor.orgId, userId: actor.id, at: { $gt: since } }),
    ChatCall.countDocuments({ orgId: actor.orgId, at: { $gt: since } }),
  ])
  if (user <= userLimit && org <= orgLimit) return
  await ChatCall.deleteOne({ _id: row._id })
  const byUser = user > userLimit
  // The wait ends when the oldest message counted against the exceeded limit leaves the hour.
  const oldest = await ChatCall.findOne({
    orgId: actor.orgId,
    ...(byUser ? { userId: actor.id } : {}),
    at: { $gt: since },
  })
    .sort({ at: 1 })
    .lean()
  const wait = Math.max(1, Math.ceil(((oldest?.at ?? now).getTime() + HOUR_MS - now.getTime()) / 1000))
  throw aiProxy.aiRateLimited(
    byUser
      ? `You have sent ${userLimit} chat messages this hour. Try again later.`
      : `Your workspace has used its ${orgLimit} chat messages for this hour. Try again later.`,
    null,
    wait,
  )
}

/**
 * Parses a server-sent-events body into frames. A frame is `event:` and `data:` lines ended by a blank line.
 * @param {ReadableStream<Uint8Array>} body
 * @returns {AsyncGenerator<Frame>}
 */
async function* parseSse(body) {
  const decoder = new TextDecoder()
  let buffer = ''
  for await (const chunk of /** @type {AsyncIterable<Uint8Array>} */ (/** @type {unknown} */ (body))) {
    buffer += decoder.decode(chunk, { stream: true })
    if (buffer.length > MAX_FRAME_BYTES) throw aiProxy.aiBadOutput('The AI sent a frame that was too large.')
    for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
      const raw = buffer.slice(0, end)
      buffer = buffer.slice(end + 2)
      const event = /^event: (.+)$/m.exec(raw)?.[1]
      const data = /^data: (.*)$/m.exec(raw)?.[1]
      if (!event || data === undefined) continue
      try {
        yield { event, data: JSON.parse(data) }
      } catch {
        throw aiProxy.aiBadOutput('The AI sent a frame we could not read.')
      }
    }
  }
}

/**
 * Keeps only the citations that point at a record that exists in this org now, with its current title.
 * @param {string} orgId
 * @param {unknown} claimed The AI service's citations (untrusted).
 * @returns {Promise<{ kept: { n: number, recordType: string, recordId: string, title: string }[], dropped: number }>}
 */
export async function verifyCitations(orgId, claimed) {
  const list = Array.isArray(claimed) ? claimed.slice(0, 10) : []
  /** @type {Set<string>} */
  const seen = new Set()
  const checked = await Promise.all(
    list.map(async (c) => {
      const { n, recordType, recordId } = c ?? {}
      if (!RAG_TYPES.includes(recordType) || typeof recordId !== 'string' || !Number.isInteger(n)) return null
      const key = `${recordType}/${recordId}`
      if (seen.has(key)) return null
      seen.add(key)
      const doc = await loadRecordDoc(orgId, recordType, recordId).catch(() => null)
      return doc ? { n, recordType, recordId, title: doc.title } : null
    }),
  )
  const kept = /** @type {{ n: number, recordType: string, recordId: string, title: string }[]} */ (
    checked.filter(Boolean)
  )
  return { kept, dropped: list.length - kept.length }
}

const TITLE_MAX = 60

/**
 * A thread's title from its first question: whitespace collapsed, cut at a word with an ellipsis when long.
 * @param {string} message
 * @returns {string}
 */
export function threadTitle(message) {
  const flat = message.replace(/\s+/g, ' ').trim()
  if (flat.length <= TITLE_MAX) return flat
  const cut = flat.slice(0, TITLE_MAX)
  const word = cut.lastIndexOf(' ')
  return `${(word > TITLE_MAX / 2 ? cut.slice(0, word) : cut).trimEnd()}\u2026`
}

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
    : await aiProxy.chatStream({ orgId: String(actor.orgId), question: body.message, history }, signal)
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
    for await (const frame of runAgent(actor, { question: body.message, history, signal, threadId: live._id, log })) {
      if (frame.event !== 'fallback') {
        yield frame
        continue
      }
      // No tool needed (or the agent could not plan): answer from the records, as the chat always did.
      const retrieval = await aiProxy.chatStream(
        { orgId: String(actor.orgId), question: body.message, history },
        signal,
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

/**
 * One page of the caller's own threads, newest first (cursor pagination: a page costs the same at any depth).
 * @param {AuthUser} actor
 * @param {{ limit?: number, cursor?: string }} query
 * @returns {Promise<{ items: { _id: unknown, title: string, updatedAt: Date }[], meta: import('../utils/queryBuilder.js').CursorMeta }>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_CURSOR
 */
export async function listThreads(actor, { limit = 20, cursor } = {}) {
  const plan = {
    filter: { orgId: actor.orgId, userId: actor.id },
    sortSpec: { updatedAt: -1 },
    skip: 0,
    limit,
    page: 1,
  }
  const { items, meta } = await cursorPaginate(ChatThread, /** @type {any} */ (plan), {
    resource: 'chat-threads',
    query: { cursor },
  })
  return { items: items.map(({ _id, title, updatedAt }) => ({ _id, title, updatedAt })), meta }
}

/**
 * One of the caller's threads with its messages.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<{ thread: Record<string, unknown>, messages: Record<string, unknown>[] }>}
 * @throws {import('../utils/http.js').AppError} 404 for an unknown thread, another org's, or another user's
 */
export async function getThread(actor, id) {
  const scope = { orgId: actor.orgId, userId: actor.id }
  const thread = await ChatThread.findOne({ _id: id, ...scope })
    .select('title updatedAt')
    .lean()
  if (!thread) throw notFound('Thread not found.')
  const messages = await ChatMessage.find({ ...scope, threadId: thread._id })
    .sort({ createdAt: 1 })
    .select('role content citations status answered createdAt steps proposals')
    .lean()
  const rated = await ChatFeedback.find({ ...scope, threadId: thread._id })
    .select('messageId rating note')
    .lean()
  const ratings = new Map(rated.map((f) => [String(f.messageId), { rating: f.rating, note: f.note ?? '' }]))
  const cited = messages.flatMap(
    (m) =>
      /** @type {{ recordType: import('../models/RagIndexJob.js').RagType, recordId: unknown }[]} */ (
        m.citations ?? []
      ),
  )
  const alive = new Map(
    await Promise.all(
      cited.map(async (c) => {
        const key = `${c.recordType}/${c.recordId}`
        return /** @type {[string, boolean]} */ ([
          key,
          Boolean(await loadRecordDoc(String(actor.orgId), c.recordType, String(c.recordId)).catch(() => null)),
        ])
      }),
    ),
  )
  const actions = new Map(
    (
      await actionsByIds(
        actor,
        messages.flatMap((m) => m.proposals ?? []),
      )
    ).map((a) => [a.id, a]),
  )
  return {
    thread,
    messages: messages.map(({ proposals, ...m }) => ({
      ...m,
      ...(proposals?.length ? { actions: proposals.flatMap((p) => actions.get(String(p)) ?? []) } : {}),
      // A record may be deleted after it was cited: the stored citation stays, marked so the UI can say so.
      ...(m.citations?.length
        ? { citations: m.citations.map((c) => ({ ...c, gone: !alive.get(`${c.recordType}/${c.recordId}`) })) }
        : {}),
      ...(ratings.has(String(m._id)) ? { feedback: ratings.get(String(m._id)) } : {}),
    })),
  }
}

/**
 * Deletes one of the caller's threads and its messages.
 * @param {AuthUser} actor
 * @param {string} id
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function deleteThread(actor, id) {
  const scope = { orgId: actor.orgId, userId: actor.id }
  await ChatThread.db.transaction(async (session) => {
    const gone = await ChatThread.findOneAndDelete({ _id: id, ...scope }, { session })
    if (!gone) throw notFound('Thread not found.')
    await ChatMessage.deleteMany({ ...scope, threadId: gone._id }, { session })
    await ChatFeedback.deleteMany({ ...scope, threadId: gone._id }, { session })
    await AgentAction.deleteMany({ ...scope, threadId: gone._id }, { session })
  })
}

/**
 * The caller's own assistant answer, or a 404 (a user message, someone else's answer, another org's, an unknown id).
 * @param {AuthUser} actor
 * @param {string} messageId
 * @returns {Promise<{ scope: { orgId: string, userId: string }, message: AnswerRow }>}
 */
async function ownAnswer(actor, messageId) {
  const scope = { orgId: actor.orgId, userId: actor.id }
  const message = /** @type {AnswerRow | null} */ (
    await ChatMessage.findOne({ _id: messageId, ...scope, role: 'assistant' }).lean()
  )
  if (!message) throw notFound('Answer not found.')
  return { scope, message }
}

/**
 * Saves (or replaces) the caller's rating of one answer, with the question and answer as an eval case.
 * @param {AuthUser} actor
 * @param {string} messageId
 * @param {import('../schemas/ai.js').FeedbackBody} body
 * @returns {Promise<{ rating: string, note: string }>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function rateAnswer(actor, messageId, body) {
  const { scope, message } = await ownAnswer(actor, messageId)
  const asked = await ChatMessage.findOne({
    ...scope,
    threadId: message.threadId,
    role: 'user',
    createdAt: { $lte: message.createdAt },
  })
    .sort({ createdAt: -1, _id: -1 })
    .lean()
  const note = body.note ?? ''
  await ChatFeedback.updateOne(
    { ...scope, messageId: message._id },
    {
      $set: {
        threadId: message.threadId,
        rating: body.rating,
        note,
        question: asked?.content ?? '',
        answer: message.content,
        answered: message.answered,
        status: message.status,
        citedIds: (message.citations ?? []).map((c) => ({ recordType: c.recordType, recordId: c.recordId })),
      },
    },
    { upsert: true },
  )
  return { rating: body.rating, note }
}

/**
 * Takes the caller's rating of an answer back.
 * @param {AuthUser} actor
 * @param {string} messageId
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 404
 */
export async function clearRating(actor, messageId) {
  const { scope, message } = await ownAnswer(actor, messageId)
  await ChatFeedback.deleteOne({ ...scope, messageId: message._id })
}
