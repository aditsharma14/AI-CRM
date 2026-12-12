// @ts-check
// Typed HTTP client to the FastAPI AI service: the internal token, the time limit, its answers re-validated, and its
// failures turned into our three error codes (AI_UNAVAILABLE 503, AI_RATE_LIMITED 429, AI_BAD_OUTPUT 502).
import { env } from '../config/index.js'
import { aiInfo, leadBriefAnswer } from '../schemas/ai.js'
import { scoreResponse } from '../schemas/score.js'
import { aiCallDuration } from '../telemetry/metrics.js'
import { AppError } from '../utils/http.js'

/** @typedef {import('../schemas/ai.js').AiInfo} AiInfo */
/** @typedef {import('../schemas/ai.js').LeadBrief} LeadBrief */
/** @typedef {import('../schemas/ai.js').AiCallMeta} AiCallMeta */

// The AI service gets AI_TIMEOUT_MS (X-Deadline-Ms) for the whole brief; Express waits a little longer, so the
// service's typed TIMEOUT or BAD_OUTPUT normally arrives first and the abort is only the backstop.
export const ABORT_MARGIN_MS = 1000
const INFO_TTL_MS = 5 * 60_000

/** An AI failure the client sees. `meta` (token counts, never content) is for the log line only. */
export class AiError extends AppError {
  /**
   * @param {number} status
   * @param {'AI_UNAVAILABLE' | 'AI_RATE_LIMITED' | 'AI_BAD_OUTPUT'} code
   * @param {string} message
   * @param {Partial<AiCallMeta> | null} [meta]
   * @param {number} [retryAfterSeconds] For a 429: sent as the Retry-After header.
   */
  constructor(status, code, message, meta = null, retryAfterSeconds) {
    super(status, code, message, retryAfterSeconds)
    this.meta = meta
  }
}

/**
 * @param {string} message Safe to show to the client.
 * @param {Partial<AiCallMeta> | null} [meta] Token counts for the log line.
 * @returns {AiError}
 */
export const aiUnavailable = (message, meta) => new AiError(503, 'AI_UNAVAILABLE', message, meta)
/**
 * @param {string} message Safe to show to the client.
 * @param {Partial<AiCallMeta> | null} [meta] Token counts for the log line.
 * @param {number} [retryAfterSeconds] How long until a retry can succeed, when known.
 * @returns {AiError}
 */
export const aiRateLimited = (message, meta, retryAfterSeconds) =>
  new AiError(429, 'AI_RATE_LIMITED', message, meta, retryAfterSeconds)
/**
 * @param {string} message Safe to show to the client.
 * @param {Partial<AiCallMeta> | null} [meta] Token counts for the log line.
 * @returns {AiError}
 */
export const aiBadOutput = (message, meta) => new AiError(502, 'AI_BAD_OUTPUT', message, meta)

const TOO_LONG = 'The AI took too long to answer. Try again in a moment.'
const DOWN = 'The AI service is not available right now. Try again later.'

/** @type {{ value: AiInfo, at: number, url: string } | null} */
let infoCache = null

/**
 * Forgets the cached /v1/info answer (tests; a changed AI_SERVICE_URL also misses it).
 * @returns {void}
 */
export function resetInfoCache() {
  infoCache = null
}

// A closed set of operation labels for the AI-call histogram (never the path itself).
const OPERATIONS = /** @type {Record<string, string>} */ ({
  '/v1/info': 'info',
  '/v1/lead-brief': 'lead_brief',
  '/v1/index': 'index',
  '/v1/index/delete': 'index_delete',
  '/v1/chat': 'chat',
  '/v1/agent/step': 'agent_step',
  '/v1/score': 'score',
})

/**
 * @param {string} path
 * @param {{ method: string, headers?: Record<string, string>, body?: string }} init
 * @param {AbortSignal} [signal] The caller's own abort (a worker that lost its job's lease), besides the timeout.
 * @returns {Promise<Response>}
 * @throws {AiError} AI_UNAVAILABLE when unreachable, too slow or aborted
 */
async function call(path, init, signal) {
  const timeout = AbortSignal.timeout(env.aiTimeoutMs + ABORT_MARGIN_MS)
  const operation = OPERATIONS[path] ?? 'other'
  const timer = aiCallDuration.startTimer({ operation })
  try {
    const res = await fetch(`${env.aiServiceUrl.replace(/\/+$/, '')}${path}`, {
      ...init,
      headers: { ...init.headers, 'x-internal-token': env.aiInternalToken ?? '' },
      signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
    })
    timer({ outcome: res.ok ? 'ok' : 'error' })
    return res
  } catch (err) {
    timer({ outcome: 'unreachable' })
    const name = err instanceof Error ? err.name : ''
    throw aiUnavailable(name === 'TimeoutError' || name === 'AbortError' ? TOO_LONG : DOWN)
  }
}

/**
 * @param {Response} res
 * @returns {Promise<unknown>} The parsed body, or null when it isn't JSON.
 */
const jsonOf = (res) => res.json().catch(() => null)

/**
 * What decides a brief besides its input (provider, model, prompt version), cached for 5 minutes.
 * @returns {Promise<AiInfo>}
 * @throws {AiError} AI_UNAVAILABLE
 */
export async function info() {
  if (infoCache && infoCache.url === env.aiServiceUrl && Date.now() - infoCache.at < INFO_TTL_MS) {
    return infoCache.value
  }
  const res = await call('/v1/info', { method: 'GET' })
  const parsed = aiInfo.safeParse(res.ok ? await jsonOf(res) : null)
  if (!parsed.success) throw aiUnavailable(DOWN)
  infoCache = { value: parsed.data, at: Date.now(), url: env.aiServiceUrl }
  return parsed.data
}

/**
 * @param {unknown} bundle The minimal lead bundle (aiBriefService.buildBundle).
 * @param {AbortSignal} [signal] Aborts the call (and reading its answer).
 * @returns {Promise<{ brief: LeadBrief, meta: AiCallMeta }>}
 * @throws {AiError}
 */
export async function leadBrief(bundle, signal) {
  const res = await call(
    '/v1/lead-brief',
    {
      method: 'POST',
      // The time this request has before `call` aborts it (less the margin): the service skips a retry that couldn't
      // finish in it and answers BAD_OUTPUT, instead of being cut off mid-attempt.
      headers: { 'content-type': 'application/json', 'x-deadline-ms': String(env.aiTimeoutMs) },
      body: JSON.stringify(bundle),
    },
    signal,
  )
  const json = await jsonOf(res)
  if (res.ok) {
    const parsed = leadBriefAnswer.safeParse(json)
    if (!parsed.success) throw aiBadOutput('The AI returned a brief we could not use. Try again.')
    return parsed.data
  }
  const body = /** @type {{ error?: { code?: string }, meta?: Partial<AiCallMeta> } | null} */ (json)
  const code = body?.error?.code
  const meta = body?.meta ?? null
  if (res.status === 429 || code === 'RATE_LIMITED') {
    throw aiRateLimited('The AI model is busy. Try again in a minute.', meta)
  }
  if (code === 'BAD_OUTPUT') throw aiBadOutput('The AI could not write a usable brief for this lead. Try again.', meta)
  if (code === 'TIMEOUT') throw aiUnavailable(TOO_LONG, meta)
  throw aiUnavailable(DOWN, meta)
}

/**
 * Sends one record's text to the search index. An older `version` than the stored one is refused by the service
 * (`indexed: false`), which is a success here: the newer text is already there.
 * @param {{ orgId: string, recordType: string, recordId: string, title: string, text: string, version: number }} doc
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>} Whether the text was stored.
 * @throws {AiError}
 */
export async function indexRecord(doc, signal) {
  const res = await call(
    '/v1/index',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(doc) },
    signal,
  )
  const json = /** @type {{ indexed?: boolean } | null} */ (await jsonOf(res))
  if (!res.ok || typeof json?.indexed !== 'boolean') throw aiUnavailable(DOWN)
  return json.indexed
}

/**
 * One lead's win probability and its top reasons. The body is counts, ages and buckets only (leadScoreService.featuresFor).
 * @param {Record<string, unknown>} features
 * @param {AbortSignal} [signal]
 * @returns {Promise<import('../schemas/score.js').ScoreResponse>}
 * @throws {AiError} AI_UNAVAILABLE when the service is down, refuses, or answers something that is not a score
 */
export async function scoreLead(features, signal) {
  const res = await call(
    '/v1/score',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(features) },
    signal,
  )
  const parsed = scoreResponse.safeParse(res.ok ? await jsonOf(res) : null)
  if (!parsed.success) throw aiUnavailable(DOWN)
  return parsed.data
}

/**
 * @param {{ orgId: string, recordType: string, recordId: string, version: number }} ref `version`: when the record was
 *   deleted; the service refuses an index call at or before it.
 * @param {AbortSignal} [signal]
 * @returns {Promise<void>}
 * @throws {AiError}
 */
export async function deleteRecordVectors(ref, signal) {
  const res = await call(
    '/v1/index/delete',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ref) },
    signal,
  )
  if (!res.ok) throw aiUnavailable(DOWN)
}

/**
 * Opens the chat stream. The caller reads the body (server-sent events) and aborts `signal` when its client leaves;
 * the same abort ends the call to the AI service, and the overall time limit applies to the whole stream.
 * @param {{ orgId: string, question: string, history: { role: string, content: string }[] }} body
 * @param {AbortSignal} signal
 * @returns {Promise<Response>}
 * @throws {AiError} when the service is unreachable or refuses the request
 */
export async function chatStream(body, signal) {
  const res = await call(
    '/v1/chat',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    signal,
  )
  if (res.ok && res.body) return res
  const json = /** @type {{ error?: { code?: string } } | null} */ (await jsonOf(res))
  if (res.status === 429 || json?.error?.code === 'RATE_LIMITED')
    throw aiRateLimited('The AI model is busy. Try again in a minute.')
  throw aiUnavailable(DOWN)
}

/**
 * One agent planning step. The AI service keeps no state: everything it needs is in `body` (the minimal bundle:
 * question, short history, the results of the tools run so far).
 * @param {Record<string, unknown>} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<unknown>} The unvalidated JSON (the caller parses it with schemas/agent.js).
 * @throws {AiError} when the service is unreachable, refuses, or its answer is not JSON
 */
export async function agentStep(body, signal) {
  const res = await call(
    '/v1/agent/step',
    { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
    signal,
  )
  const json = await jsonOf(res)
  if (res.ok && json) return json
  const code = /** @type {{ error?: { code?: string } } | null} */ (json)?.error?.code
  if (res.status === 429 || code === 'RATE_LIMITED') throw aiRateLimited('The AI model is busy. Try again in a minute.')
  if (res.status === 502 || code === 'BAD_OUTPUT') throw aiBadOutput('The AI gave an answer we could not use.')
  throw aiUnavailable(DOWN)
}
