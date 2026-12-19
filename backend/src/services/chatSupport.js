// @ts-check
// Chat plumbing: the hourly limits, the SSE frame parser, citation re-checking and thread titles.
import { env } from '../config/index.js'
import { ChatCall } from '../models/Chat.js'
import { RAG_TYPES } from '../models/RagIndexJob.js'
import { isDemoActor } from '../utils/demo.js'
import * as aiProxy from './aiProxyService.js'
import { loadRecordDoc } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {{ event: string, data: Record<string, unknown> }} Frame */

export const CHAT_USER_PER_HOUR = 30
export const CHAT_ORG_PER_HOUR = 100
const HOUR_MS = 3_600_000
const MAX_FRAME_BYTES = 256 * 1024

/**
 * Counts one message against the user's and the org's hourly limits: insert first, then count, so two processes
 * cannot both see room for one more.
 * @param {AuthUser} actor
 * @returns {Promise<void>}
 * @throws {aiProxy.AiError} 429 AI_RATE_LIMITED
 */
export async function countMessage(actor) {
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
export async function* parseSse(body) {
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
