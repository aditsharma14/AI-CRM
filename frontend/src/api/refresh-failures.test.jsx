// Only a 401 ends a session (plan 80 review of stage 3). A refresh that gets 429, 503 or no answer keeps it, says "Reconnecting"
// and asks again; a 401 ends it. Start-up and the refresh-on-401 interceptor behave the same.
import { render, screen, waitFor } from '@testing-library/react'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { API, ok, server } from '../../tests/server.js'
import { SessionProvider } from '../context/SessionContext.jsx'
import { useSession } from '../context/useSession.js'
import { api, getAccessToken, refreshAccessToken, refreshSession, setAccessToken, setOnUnauthorized } from './client.js'
import { refreshTuning } from './refreshRetry.js'

const tuning = { ...refreshTuning }
beforeEach(() => {
  refreshTuning.delaysMs = [5, 5, 5, 5]
  setAccessToken(null)
})
afterEach(() => {
  Object.assign(refreshTuning, tuning)
  setOnUnauthorized(() => {})
})

function Who() {
  const { user, isBootstrapping } = useSession()
  return <p>{isBootstrapping ? 'starting' : user ? `signed in as ${user.name}` : 'guest'}</p>
}
const renderApp = () =>
  render(
    <SessionProvider>
      <Who />
    </SessionProvider>,
  )

/** A refresh endpoint that answers `fails` in turn, then the session. */
function refreshAnswers(fails) {
  let n = 0
  const user = makeUser('member')
  server.use(
    http.post(`${API}/auth/refresh`, () => {
      const fail = fails[n++]
      if (fail === 'network') return HttpResponse.error()
      if (fail) return HttpResponse.json({ success: false, data: null, error: { code: 'X', message: 'x' } }, fail)
      return ok({ accessToken: 'fresh-token', user })
    }),
  )
  return { user, calls: () => n }
}

describe('at start-up', () => {
  it('a 401 is a guest, at once, with no banner', async () => {
    refreshAnswers([{ status: 401 }])
    renderApp()
    expect(await screen.findByText('guest')).toBeInTheDocument()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it.each([
    ['503', { status: 503 }],
    ['429 with Retry-After', { status: 429, headers: { 'Retry-After': '0' } }],
    ['no answer at all (offline)', 'network'],
  ])('%s: the session is kept, "Reconnecting" shows, and the next answer signs in', async (_n, failure) => {
    const { user, calls } = refreshAnswers([failure, failure, null])
    renderApp()
    expect(await screen.findByText(`signed in as ${user.name}`)).toBeInTheDocument()
    expect(calls()).toBe(3)
    expect(getAccessToken()).toBe('fresh-token')
  })

  it('shows "Reconnecting" while it retries, and not after', async () => {
    refreshTuning.delaysMs = [150, 150, 150, 150]
    const { user } = refreshAnswers([{ status: 503 }, null])
    renderApp()
    expect(await screen.findByRole('status')).toHaveTextContent(/Reconnecting/)
    expect(await screen.findByText(`signed in as ${user.name}`)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  })
})

describe('mid-session, when a request gets 401', () => {
  async function expired() {
    setAccessToken('stale-token')
    const ended = vi.fn()
    setOnUnauthorized(ended)
    let first = true
    server.use(
      http.get(`${API}/leads`, ({ request }) => {
        const stale = request.headers.get('authorization') === 'Bearer stale-token'
        if (stale && first) {
          first = false
          return HttpResponse.json(
            { success: false, data: null, error: { code: 'UNAUTHORIZED', message: 'x' } },
            { status: 401 },
          )
        }
        return ok([{ _id: 'l1' }])
      }),
    )
    return ended
  }

  it.each([
    ['503', { status: 503 }],
    ['429', { status: 429, headers: { 'Retry-After': '0' } }],
    ['offline', 'network'],
  ])('a refresh that gets %s is retried, the session is kept, and the request then succeeds', async (_n, failure) => {
    const ended = await expired()
    refreshAnswers([failure, null])
    const res = await api.get('/leads')
    expect(res.data.data).toEqual([{ _id: 'l1' }])
    expect(ended).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('fresh-token')
  })

  it('a refresh that keeps failing for good ends the request, not the session', async () => {
    const ended = await expired()
    refreshAnswers(Array(9).fill({ status: 503 }))
    await expect(api.get('/leads')).rejects.toMatchObject({ response: { status: 503 } })
    expect(ended).not.toHaveBeenCalled()
    expect(getAccessToken()).toBe('stale-token')
  })

  it('a 401 from the refresh ends the session', async () => {
    const ended = await expired()
    refreshAnswers([{ status: 401 }])
    await expect(api.get('/leads')).rejects.toMatchObject({ response: { status: 401 } })
    expect(ended).toHaveBeenCalledTimes(1)
    expect(getAccessToken()).toBe(null)
  })
})

describe('many callers while the server is out of reach share one retry loop', () => {
  /** Ten callers, 10 ms apart; the server answers `fails` in turn. */
  async function tenCallers(call) {
    const out = []
    for (let i = 0; i < 10; i++) {
      out.push(
        call().then(
          (v) => ({ ok: v }),
          (e) => ({ error: e }),
        ),
      )
      await new Promise((r) => setTimeout(r, 10))
    }
    return Promise.all(out)
  }
  /** The most banners on screen at once while `run` goes. */
  async function mostBanners(run) {
    let most = 0
    const watch = new MutationObserver(() => {
      most = Math.max(most, document.querySelectorAll('[role="status"]').length)
    })
    watch.observe(document.body, { childList: true, subtree: true })
    const result = await run()
    watch.disconnect()
    return { most, result }
  }

  it('one request per try, one banner, and every caller gets the session', async () => {
    refreshTuning.delaysMs = [60, 60, 60, 60]
    const { calls } = refreshAnswers([{ status: 503 }, { status: 503 }, { status: 503 }, null])
    const { most, result } = await mostBanners(() => tenCallers(() => refreshAccessToken()))
    expect(result.every((r) => r.ok === 'fresh-token')).toBe(true)
    expect(calls()).toBe(4)
    expect(most).toBe(1)
  })

  it('a start-up that joins a loop which gives up keeps trying', async () => {
    refreshTuning.delaysMs = [5, 5]
    const { user, calls } = refreshAnswers(Array(5).fill({ status: 503 }).concat([null]))
    const giveUp = refreshSession(false)
    const bootstrap = refreshSession(true)
    await expect(giveUp).rejects.toMatchObject({ response: { status: 503 } })
    await expect(bootstrap).resolves.toMatchObject({ accessToken: 'fresh-token', user })
    expect(calls()).toBe(6)
  })

  it('a 401 during the retries ends the session once, for all callers', async () => {
    refreshTuning.delaysMs = [60, 60, 60, 60]
    setAccessToken('stale-token')
    const ended = vi.fn()
    setOnUnauthorized(ended)
    const { calls } = refreshAnswers([{ status: 503 }, { status: 503 }, { status: 401 }])
    const result = await tenCallers(() => refreshAccessToken())
    expect(result.every((r) => r.error?.response?.status === 401)).toBe(true)
    expect(ended).toHaveBeenCalledTimes(1)
    expect(calls()).toBe(3)
    expect(getAccessToken()).toBe(null)
  })
})
