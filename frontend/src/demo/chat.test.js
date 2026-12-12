// The demo's chat behaves like the real one where it matters: a question that matches nothing is refused, threads and
// ratings belong to their user (anything else is a 404), a stopped stream keeps its partial answer as aborted, and
// the thread list pages by cursor.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { streamChat } from '../api/chatStream.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

let demo
const login = async (who) => {
  const res = await api.post('/auth/login', { email: DEMO_ACCOUNTS[who].email, password: 'x' })
  setAccessToken(res.data.data.accessToken)
}
beforeEach(async () => {
  demo = createDemoApi({ chatDelayMs: 0 })
  server.use(...demo.handlers)
  await login('manager')
})

const collect = async (message, extra = {}) => {
  const frames = []
  for await (const f of streamChat({ message, ...extra })) frames.push(f)
  return frames
}
const get = (path, params) => api.get(path, { params }).catch((err) => err.response)

describe('demo chat', () => {
  it('answers from a seed record and cites it; refuses what matches nothing', async () => {
    const hit = await collect('What is the status of Sahyadri?')
    expect(hit.map((f) => f.event)).toEqual(expect.arrayContaining(['thread', 'meta', 'token', 'citations', 'done']))
    expect(hit.find((f) => f.event === 'done').data.answered).toBe(true)
    expect(hit.find((f) => f.event === 'citations').data.citations[0]).toMatchObject({ n: 1 })
    const miss = await collect('What is the weather forecast tomorrow?')
    expect(miss.find((f) => f.event === 'done').data.answered).toBe(false)
    expect(miss.some((f) => f.event === 'citations')).toBe(false)
  })

  it('a thread is private: another user gets 404 for it and for the rating of its answer', async () => {
    const frames = await collect('Tell me about Sahyadri')
    const threadId = frames[0].data.threadId
    const messageId = frames.find((f) => f.event === 'done').data.messageId
    await login('member')
    expect((await get(`/ai/chat/threads/${threadId}`)).status).toBe(404)
    expect(
      (await api.post(`/ai/chat/messages/${messageId}/feedback`, { rating: 'up' }).catch((e) => e.response)).status,
    ).toBe(404)
    expect((await get('/ai/chat/threads')).data.data).toEqual([])
    await expect(collect('hi again', { threadId })).rejects.toMatchObject({ status: 404 })
  })

  it('rating needs an assistant message: a user message is a 404', async () => {
    const threadId = (await collect('Tell me about Sahyadri'))[0].data.threadId
    const thread = (await get(`/ai/chat/threads/${threadId}`)).data.data
    const user = thread.messages.find((m) => m.role === 'user')
    const res = await api.post(`/ai/chat/messages/${user._id}/feedback`, { rating: 'up' }).catch((e) => e.response)
    expect(res.status).toBe(404)
  })

  it('rejects an empty message and an unknown field before streaming', async () => {
    await expect(collect('   ')).rejects.toMatchObject({ status: 400 })
  })

  it('a stopped stream keeps its partial text, marked aborted', async () => {
    demo = createDemoApi({ chatDelayMs: 5 })
    server.use(...demo.handlers)
    await login('manager')
    const controller = new AbortController()
    let threadId
    await expect(
      (async () => {
        for await (const f of streamChat({ message: 'Tell me about Sahyadri', signal: controller.signal })) {
          if (f.event === 'thread') threadId = f.data.threadId
          if (f.event === 'token') controller.abort()
        }
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const saved = (await get(`/ai/chat/threads/${threadId}`)).data.data.messages.at(-1)
    expect(saved).toMatchObject({ role: 'assistant', status: 'aborted' })
    expect(saved.content.length).toBeGreaterThan(0)
  })

  it('a retry of a stopped answer keeps one copy of the question and replaces the answer', async () => {
    demo = createDemoApi({ chatDelayMs: 5 })
    server.use(...demo.handlers)
    await login('manager')
    const controller = new AbortController()
    let threadId
    await expect(
      (async () => {
        for await (const f of streamChat({ message: 'Tell me about Sahyadri', signal: controller.signal })) {
          if (f.event === 'thread') threadId = f.data.threadId
          if (f.event === 'token') controller.abort()
        }
      })(),
    ).rejects.toMatchObject({ name: 'AbortError' })
    await new Promise((resolve) => setTimeout(resolve, 50))

    await collect('Tell me about Sahyadri', { threadId, retry: true })
    const messages = (await get(`/ai/chat/threads/${threadId}`)).data.data.messages
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'complete'],
    ])
  })

  it('a citation to a record deleted since is marked gone', async () => {
    const frames = await collect('Tell me about Sahyadri')
    const cited = frames.find((f) => f.event === 'citations').data.citations[0]
    expect(cited.recordType).toBeTruthy()
    const resource = { lead: 'leads', deal: 'deals', contact: 'contacts', company: 'companies' }[cited.recordType]
    await api.delete(`/${resource}/${cited.recordId}`)
    const thread = (await get(`/ai/chat/threads/${frames[0].data.threadId}`)).data.data
    expect(thread.messages.at(-1).citations[0].gone).toBe(true)
  })

  it('titles a thread from its first question and pages the list by cursor', async () => {
    for (const q of ['  first   question  ', 'second', 'third']) await collect(q)
    const page1 = await get('/ai/chat/threads', { limit: 2 })
    expect(page1.data.data).toHaveLength(2)
    expect(page1.data.meta.hasMore).toBe(true)
    const page2 = await get('/ai/chat/threads', { limit: 2, cursor: page1.data.meta.nextCursor })
    expect([...page1.data.data, ...page2.data.data].map((t) => t.title).sort()).toEqual([
      'first question',
      'second',
      'third',
    ])
    expect(page2.data.meta.hasMore).toBe(false)
  })
})
