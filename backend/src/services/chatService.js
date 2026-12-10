// @ts-check
// The AI chat. Threads and messages belong to the user who started them (another user's thread, even in the same org,
// is a 404). A message is counted against the hourly limits when it is sent. The answer is streamed from the AI
// service to the browser as server-sent events; what is kept is the text that actually arrived, marked complete,
// aborted (the user left) or error (the AI failed or ran out of time). Citations are re-checked against the org's own
// records before anyone sees them: the AI service's word that a record exists is not enough.
import { env } from '../config/index.js'
import { ChatCall, ChatMessage, ChatThread } from '../models/Chat.js'
import { RAG_TYPES } from '../models/RagIndexJob.js'
import { notFound } from '../utils/http.js'
import * as aiProxy from './aiProxyService.js'
import { loadRecordDoc } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ event: string, data: Record<string, unknown> }} Frame */
/** @typedef {import('./aiBriefService.js').Log} Log */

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
  const row = await ChatCall.create({ orgId: actor.orgId, userId: actor.id, at: now })
  const [user, org] = await Promise.all([
    ChatCall.countDocuments({ orgId: actor.orgId, userId: actor.id, at: { $gt: since } }),
    ChatCall.countDocuments({ orgId: actor.orgId, at: { $gt: since } }),
  ])
  if (user <= CHAT_USER_PER_HOUR && org <= CHAT_ORG_PER_HOUR) return
  await ChatCall.deleteOne({ _id: row._id })
  throw aiProxy.aiRateLimited(
    user > CHAT_USER_PER_HOUR
      ? `You have sent ${CHAT_USER_PER_HOUR} chat messages this hour. Try again later.`
      : `Your workspace has used its ${CHAT_ORG_PER_HOUR} chat messages for this hour. Try again later.`,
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
  if (!env.aiEnabled) throw aiProxy.aiUnavailable('AI features are turned off for this workspace.')
  const scope = { orgId: actor.orgId, userId: actor.id }
  const thread = body.threadId ? await ChatThread.findOne({ _id: body.threadId, ...scope }) : null
  if (body.threadId && !thread) throw notFound('Thread not found.')
  await countMessage(actor)
  const history = thread
    ? (
        await ChatMessage.find({ ...scope, threadId: thread._id, status: 'complete' })
          .sort({ createdAt: -1 })
          .limit(HISTORY_TURNS)
          .lean()
      )
        .reverse()
        .map((m) => ({ role: m.role, content: m.content }))
    : []
  const upstream = await aiProxy.chatStream({ orgId: String(actor.orgId), question: body.message, history }, signal)
  const live = thread ?? (await ChatThread.create({ ...scope, title: body.message.slice(0, 80) }))
  await ChatMessage.create({ ...scope, threadId: live._id, role: 'user', content: body.message })
  const upstreamBody = /** @type {ReadableStream<Uint8Array>} */ (upstream.body)

  /** @returns {AsyncGenerator<Frame>} */
  async function* frames() {
    let text = ''
    /** @type {'complete' | 'aborted' | 'error'} */
    let status = 'aborted'
    let answered = false
    /** @type {{ n: number, recordType: string, recordId: string, title: string }[]} */
    let citations = []
    try {
      yield { event: 'thread', data: { threadId: String(live._id) } }
      for await (const frame of parseSse(upstreamBody)) {
        if (frame.event === 'token' && typeof frame.data.text === 'string') {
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
      }).catch((err) => {
        log.error({ err }, 'chat: could not save the answer')
        return null
      })
      await ChatThread.updateOne({ _id: live._id, ...scope }, { $set: { updatedAt: new Date() } }).catch(() => null)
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
 * The caller's own threads, newest first.
 * @param {AuthUser} actor
 * @param {{ limit?: number }} query
 * @returns {Promise<{ _id: unknown, title: string, updatedAt: Date }[]>}
 */
export async function listThreads(actor, { limit = 50 } = {}) {
  return ChatThread.find({ orgId: actor.orgId, userId: actor.id })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .select('title updatedAt')
    .lean()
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
    .select('role content citations status answered createdAt')
    .lean()
  return { thread, messages }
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
  })
}
