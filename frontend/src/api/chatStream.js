// @ts-check
// The chat stream: POST /api/v1/ai/chat read with fetch + ReadableStream (EventSource cannot POST or send an
// Authorization header, ADR 0019). Same-origin, same bearer token, and the same single-flight refresh as axios on a 401.
import { getAccessToken, refreshAccessToken } from './client.js'

/** A failure before the first byte: the API's envelope error, or a proxy's page. */
export class ChatStreamError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   * @param {number | null} retryAfter Seconds from the Retry-After header, when the server sent one.
   */
  constructor(status, code, message, retryAfter = null) {
    super(message)
    this.name = 'ChatStreamError'
    this.status = status
    this.code = code
    this.retryAfter = retryAfter
  }
}

/**
 * @param {unknown} body
 * @param {AbortSignal} [signal]
 * @returns {Promise<Response>}
 */
const open = (body, signal) => {
  const token = getAccessToken()
  return fetch('/api/v1/ai/chat', {
    method: 'POST',
    credentials: 'same-origin',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  })
}

/**
 * @param {Response} res
 * @returns {Promise<ChatStreamError>}
 */
async function failure(res) {
  const seconds = Number(res.headers.get('retry-after'))
  const retryAfter = Number.isFinite(seconds) && seconds > 0 ? seconds : null
  const envelope = await res.json().catch(() => null)
  const error = envelope?.error
  return new ChatStreamError(
    res.status,
    error?.code ?? 'UNKNOWN',
    error?.message ?? 'The chat could not be reached. Try again.',
    retryAfter,
  )
}

/**
 * Sends one message and yields the server's frames as they arrive: `{ event, data }` for thread, meta, token,
 * citations, done and error. Aborting `signal` ends the read with an AbortError.
 * @param {{ message: string, threadId?: string, retry?: boolean, signal?: AbortSignal }} options `retry`: the same question
 *   again, replacing the thread's failed or stopped answer.
 * @returns {AsyncGenerator<{ event: string, data: Record<string, unknown> }>}
 * @throws {ChatStreamError} before the first frame; AbortError when aborted
 */
export async function* streamChat({ message, threadId, retry, signal }) {
  const body = { message, ...(threadId ? { threadId } : {}), ...(retry && threadId ? { retry: true } : {}) }
  let res = await open(body, signal)
  if (res.status === 401 && getAccessToken()) {
    await refreshAccessToken() // logs out on failure and throws
    res = await open(body, signal)
  }
  if (!res.ok || !res.body) throw await failure(res)

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      for (let end = buffer.indexOf('\n\n'); end !== -1; end = buffer.indexOf('\n\n')) {
        const raw = buffer.slice(0, end)
        buffer = buffer.slice(end + 2)
        const event = /^event: (.+)$/m.exec(raw)?.[1]
        const data = /^data: (.*)$/m.exec(raw)?.[1]
        if (event && data !== undefined) yield { event, data: JSON.parse(data) }
      }
    }
  } finally {
    // Leaving early (abort, a consumer that stops) cancels the body, which closes the connection.
    reader.cancel().catch(() => {})
  }
}
