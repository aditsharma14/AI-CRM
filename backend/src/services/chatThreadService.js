// @ts-check
// A user's chat threads and the ratings on answers: list, read, delete, rate. The streaming turn is chatService.
import AgentAction from '../models/AgentAction.js'
import { ChatMessage, ChatThread } from '../models/Chat.js'
import { ChatFeedback } from '../models/ChatFeedback.js'
import { notFound } from '../utils/http.js'
import { cursorPaginate } from '../utils/queryBuilder.js'
import { actionsByIds } from './agentService.js'
import { loadRecordDoc } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ _id: import('mongoose').Types.ObjectId, threadId: import('mongoose').Types.ObjectId, content: string, answered: boolean, status: string, createdAt: Date, citations?: { recordType?: string, recordId?: import('mongoose').Types.ObjectId }[] }} AnswerRow */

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
