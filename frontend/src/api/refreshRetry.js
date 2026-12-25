// @ts-check
// Asking for a session again after a failure that says nothing about it (the server busy, down or unreachable). Loaded
// only when that happens: client.js imports it lazily, so the first load does not carry it.
import { api } from './client.js'

/** How long to wait between tries (a 429's Retry-After wins, capped). Tests shorten it. */
export const refreshTuning = { delaysMs: [1000, 2000, 4000, 8000], maxRetryAfterMs: 10_000 }

/**
 * @param {unknown} firstError the transient failure that sent us here
 * @param {boolean} forever keep asking until the server answers, else stop after the last delay and throw
 * @returns {Promise<{ accessToken: string, user: any }>}
 */
export async function retryRefresh(firstError, forever) {
  const { delaysMs, maxRetryAfterMs } = refreshTuning
  let error = firstError
  // A plain element, not React state: this module is loaded only while the server is out of reach.
  const banner = document.createElement('div')
  banner.setAttribute('role', 'status')
  banner.className = 'bg-accent-50 p-2 text-center text-sm text-accent'
  banner.textContent = 'Reconnecting… your session is kept.'
  document.body.prepend(banner)
  try {
    for (let n = 0; ; n++) {
      if (!forever && n >= delaysMs.length) throw error
      const after = Number(/** @type {any} */ (error).response?.headers?.['retry-after']) * 1000
      await new Promise((r) =>
        setTimeout(r, after ? Math.min(after, maxRetryAfterMs) : delaysMs[Math.min(n, delaysMs.length - 1)]),
      )
      try {
        return (await api.post('/auth/refresh')).data.data
      } catch (next) {
        const status = /** @type {import('axios').AxiosError} */ (next).response?.status
        if (status && status !== 429 && status < 500) throw next
        error = next
      }
    }
  } finally {
    banner.remove()
  }
}
