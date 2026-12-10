// The chat stream over fetch: frames parsed across chunk boundaries, the access token sent, one refresh on a 401 (shared
// with axios' single flight; a failed one logs out), pre-stream errors as typed errors (a 429 with its Retry-After),
// and an abort that ends the read.
import { http, HttpResponse } from 'msw'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { API, fail, ok, server } from '../../tests/server.js'
import { ChatStreamError, streamChat } from './chatStream.js'
import { setAccessToken, setOnUnauthorized } from './client.js'

const enc = new TextEncoder()
const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/** A streamed 200 whose chunks arrive one by one (the test may cut a frame anywhere). */
function streamOf(chunks, { gate } = {}) {
  return new HttpResponse(
    new ReadableStream({
      async start(controller) {
        for (const chunk of chunks) {
          if (gate) await gate()
          controller.enqueue(enc.encode(chunk))
        }
        controller.close()
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}
const collect = async (iterable) => {
  const out = []
  for await (const f of iterable) out.push(f)
  return out
}

afterEach(() => {
  setAccessToken(null)
  setOnUnauthorized(() => {})
})

describe('streamChat', () => {
  it('yields the frames, even when a chunk ends in the middle of one', async () => {
    const all = frame('thread', { threadId: 't1' }) + frame('token', { text: 'Hel' }) + frame('token', { text: 'lo' })
    server.use(http.post(`${API}/ai/chat`, () => streamOf([all.slice(0, 20), all.slice(20, 75), all.slice(75)])))
    const got = await collect(streamChat({ message: 'hi' }))
    expect(got).toEqual([
      { event: 'thread', data: { threadId: 't1' } },
      { event: 'token', data: { text: 'Hel' } },
      { event: 'token', data: { text: 'lo' } },
    ])
  })

  it('sends the body, the bearer token and no cookie-borne identity in the body', async () => {
    setAccessToken('tok')
    const seen = []
    server.use(
      http.post(`${API}/ai/chat`, async ({ request }) => {
        seen.push([request.headers.get('authorization'), await request.json()])
        return streamOf([frame('done', { answered: true })])
      }),
    )
    await collect(streamChat({ message: 'hi', threadId: 'abc' }))
    expect(seen).toEqual([['Bearer tok', { message: 'hi', threadId: 'abc' }]])
  })

  it('on a 401 refreshes once and replays with the new token', async () => {
    setAccessToken('old')
    let refreshes = 0
    server.use(
      http.post(`${API}/auth/refresh`, () => {
        refreshes += 1
        return ok({ accessToken: 'fresh' })
      }),
      http.post(`${API}/ai/chat`, ({ request }) =>
        request.headers.get('authorization') === 'Bearer fresh'
          ? streamOf([frame('done', { answered: true })])
          : fail(401, 'UNAUTHORIZED', 'Token expired.'),
      ),
    )
    expect(await collect(streamChat({ message: 'hi' }))).toHaveLength(1)
    expect(refreshes).toBe(1)
  })

  it('a failed refresh logs out (like the axios path) and throws', async () => {
    setAccessToken('old')
    const out = vi.fn()
    setOnUnauthorized(out)
    server.use(
      http.post(`${API}/auth/refresh`, () => fail(401, 'UNAUTHORIZED', 'Refresh token invalid.')),
      http.post(`${API}/ai/chat`, () => fail(401, 'UNAUTHORIZED', 'Token expired.')),
    )
    await expect(collect(streamChat({ message: 'hi' }))).rejects.toBeTruthy()
    expect(out).toHaveBeenCalledTimes(1)
  })

  it('a 429 is a ChatStreamError with the code, the message and the Retry-After seconds', async () => {
    server.use(
      http.post(`${API}/ai/chat`, () =>
        HttpResponse.json(
          { success: false, data: null, error: { code: 'AI_RATE_LIMITED', message: 'Too many.' }, meta: null },
          { status: 429, headers: { 'Retry-After': '120' } },
        ),
      ),
    )
    const err = await collect(streamChat({ message: 'hi' })).catch((e) => e)
    expect(err).toBeInstanceOf(ChatStreamError)
    expect(err).toMatchObject({ status: 429, code: 'AI_RATE_LIMITED', message: 'Too many.', retryAfter: 120 })
  })

  it('a non-JSON failure (a proxy page) is still a ChatStreamError', async () => {
    server.use(http.post(`${API}/ai/chat`, () => new HttpResponse('<html>bad gateway</html>', { status: 502 })))
    const err = await collect(streamChat({ message: 'hi' })).catch((e) => e)
    expect(err).toBeInstanceOf(ChatStreamError)
    expect(err.status).toBe(502)
  })

  it('aborting ends the read with an AbortError', async () => {
    let release
    const gate = () => new Promise((resolve) => (release = resolve))
    server.use(
      http.post(`${API}/ai/chat`, () =>
        streamOf([frame('token', { text: 'a' }), frame('token', { text: 'b' })], { gate }),
      ),
    )
    const controller = new AbortController()
    const it = streamChat({ message: 'hi', signal: controller.signal })
    const first = it.next()
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    release()
    expect((await first).value.data.text).toBe('a')
    const second = it.next()
    controller.abort()
    await expect(second).rejects.toMatchObject({ name: 'AbortError' })
  })
})
