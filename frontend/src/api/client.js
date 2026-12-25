// @ts-check
// Axios instance, access-token holder, the refresh-on-401 interceptor, and idempotent writes (one key per mutation).
import axios from 'axios'

export const api = axios.create({
  baseURL: '/api/v1',
  withCredentials: true, // ships the httpOnly refresh cookie
})

// The access token lives in memory only (never localStorage) to limit XSS
// blast radius — SessionContext is the only thing that calls this setter.
/** @type {string | null} */
let accessToken = null
/** @param {string | null} token */
export const setAccessToken = (token) => {
  accessToken = token
}
/** @returns {string | null} */
export const getAccessToken = () => accessToken

// SessionContext registers this once, so a failed refresh can trigger a
// logout/redirect without client.js importing React context (no cycle).
let onUnauthorized = () => {}
/** @param {() => void} fn */
export const setOnUnauthorized = (fn) => {
  onUnauthorized = fn
}

api.interceptors.request.use((config) => {
  if (accessToken) config.headers.Authorization = `Bearer ${accessToken}`
  return config
})

/**
 * Sends a write the server makes idempotent (docs/conventions.md#idempotency) with one Idempotency-Key for the whole
 * mutation. A dropped connection or a 409 IDEMPOTENCY_IN_PROGRESS is retried with that same key, so a write the
 * server already committed is replayed, not repeated. The refresh-on-401 replay below resends the same config, and so
 * the same key. Any other answer the server gave is final.
 * @param {(config: import('axios').AxiosRequestConfig) => Promise<import('axios').AxiosResponse>} send
 * @param {{ retries?: number, delayMs?: number }} [options] delayMs doubles on each retry.
 * @returns {Promise<import('axios').AxiosResponse>}
 */
export async function idempotent(send, { retries = 2, delayMs = 300 } = {}) {
  const config = { headers: { 'Idempotency-Key': crypto.randomUUID() } }
  for (let attempt = 0; ; attempt++) {
    try {
      return await send(config)
    } catch (err) {
      const error = /** @type {import('axios').AxiosError<any>} */ (err)
      const inProgress = error.response?.data?.error?.code === 'IDEMPOTENCY_IN_PROGRESS'
      if ((error.response && !inProgress) || attempt >= retries) throw error
      await new Promise((resolve) => setTimeout(resolve, delayMs * 2 ** attempt))
    }
  }
}

/** Resources whose POST takes an Idempotency-Key. A create anywhere else is sent once, never retried. */
const IDEMPOTENT_CREATES = new Set(['leads', 'deals'])

/**
 * @param {string} resource
 * @param {unknown} payload
 * @returns {Promise<unknown>} The created record.
 */
export async function createRecord(resource, payload) {
  /** @param {import('axios').AxiosRequestConfig} [config] */
  const send = (config) => api.post(`/${resource}`, payload, config)
  const res = IDEMPOTENT_CREATES.has(resource) ? await idempotent(send) : await send()
  return res.data.data
}

/**
 * How long a refresh waits before trying again after a failure that says nothing about the session (the server busy, down or
 * unreachable). Tests shorten it.
 */
export const refreshTuning = { delaysMs: [1000, 2000, 4000, 8000], maxRetryAfterMs: 10_000 }

// SessionContext registers this once: it shows "Reconnecting" while a refresh is being retried.
let onReconnecting = (/** @type {boolean} */ _on) => {}
/** @param {(on: boolean) => void} fn */
export const setOnReconnecting = (fn) => {
  onReconnecting = fn
}

/**
 * A failure that says nothing about the session: no answer at all, 429, or the server failing. Only a 401 ends a session.
 * @param {unknown} error
 * @returns {boolean}
 */
export function isTransient(error) {
  const status = /** @type {import('axios').AxiosError} */ (error).response?.status
  return status === undefined || status === 429 || status >= 500
}

/** @type {Promise<{ accessToken: string, user: any }> | null} */
let refreshPromise = null

/**
 * One POST /auth/refresh, retried while the failure is transient (a 429 waits its Retry-After). A 401 or any other plain
 * answer is final and thrown; so is the last transient error after the retries are used up. Callers in flight share it.
 * @returns {Promise<{ accessToken: string, user: any }>}
 */
export function refreshSession() {
  refreshPromise ??= (async () => {
    try {
      for (let attempt = 0; ; attempt++) {
        try {
          const { data } = await api.post('/auth/refresh')
          return data.data
        } catch (error) {
          if (!isTransient(error) || attempt >= refreshTuning.delaysMs.length) throw error
          onReconnecting(true)
          const retryAfter = Number(
            /** @type {import('axios').AxiosError} */ (error).response?.headers?.['retry-after'],
          )
          const wait = Number.isFinite(retryAfter)
            ? Math.min(retryAfter * 1000, refreshTuning.maxRetryAfterMs)
            : refreshTuning.delaysMs[attempt]
          await new Promise((resolve) => setTimeout(resolve, wait))
        }
      }
    } finally {
      onReconnecting(false)
      refreshPromise = null
    }
  })()
  return refreshPromise
}

/**
 * Trades the refresh cookie for a new access token. Callers in flight share one call. Only a 401 clears the session and
 * runs the logout hook (once, the same for axios and for fetch, the chat stream); a busy, unreachable or failing server
 * leaves the session as it is and the error goes to the caller.
 * @returns {Promise<string>} The new access token.
 */
export async function refreshAccessToken() {
  try {
    const session = await refreshSession()
    setAccessToken(session.accessToken)
    return session.accessToken
  } catch (error) {
    if (/** @type {import('axios').AxiosError} */ (error).response?.status === 401) {
      setAccessToken(null)
      onUnauthorized()
    }
    throw error
  }
}

api.interceptors.response.use(
  (response) => response,
  async (/** @type {import('axios').AxiosError} */ error) => {
    const { response } = error
    const config = /** @type {import('axios').InternalAxiosRequestConfig & { _retried?: boolean }} */ (error.config)
    const isAuthRoute = config?.url?.startsWith('/auth/')

    if (response?.status !== 401 || isAuthRoute || config._retried) {
      return Promise.reject(error)
    }

    // No access token to begin with means this is a guest browsing a page
    // that happens to need a session (see ProtectedRoute) — an expected
    // 401, not an expired session. Attempting a refresh — and, on its
    // failure, clearing the query cache via onUnauthorized — would wipe the
    // in-flight query this same interceptor is handling, leaving its
    // useQuery() stuck "loading" forever. Just let it reject normally...
    if (!accessToken) {
      // ...except when they were actually trying to change something (not
      // just viewing a list). Browsing is free; "doing stuff" needs a login,
      // so send them there instead of leaving a form silently failing.
      if (config.method !== 'get') {
        // BASE_URL, not '/': the GitHub Pages demo lives under /AI-CRM/.
        window.location.assign(`${import.meta.env.BASE_URL}login`)
      }
      return Promise.reject(error)
    }
    config._retried = true

    // Multiple 401s in flight share one refresh call instead of racing; a failed one has already logged out.
    try {
      await refreshAccessToken()
    } catch (refreshError) {
      return Promise.reject(refreshError)
    }
    return api(config)
  },
)
