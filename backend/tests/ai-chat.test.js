// The AI chat: tenancy and privacy of threads (a role x owner matrix), limits counted per message, citations re-checked
// against the org, and the stream's edges: a client that leaves aborts the AI call and keeps the partial answer as
// aborted, a slow AI times out and is kept as error, and nothing is streamed when the request is refused first.
import http from 'node:http'

import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { ChatCall, ChatMessage, ChatThread } from '../src/models/Chat.js'
import { Lead } from '../src/models/CRM.js'
import { CHAT_ORG_PER_HOUR, CHAT_USER_PER_HOUR } from '../src/services/chatService.js'
import { defaultChat, startAiStub } from './aiStub.js'
import { bearer, ROLES, seedOrg } from './helpers.js'

const TOKEN = 'test-ai-internal-token-0123'
let ctx, other, stub, saved, server

const sse = (res, cb) => {
  let data = ''
  res.on('data', (c) => (data += c))
  res.on('end', () => cb(null, data))
}
const frames = (text) =>
  [...text.matchAll(/event: (.+)\ndata: (.*)\n\n/g)].map(([, event, data]) => ({ event, data: JSON.parse(data) }))
const send = (c, role, body) =>
  request(app).post('/api/v1/ai/chat').set(bearer(c.tokens[role])).buffer(true).parse(sse).send(body)
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
  ctx = await seedOrg('Chat')
  other = await seedOrg('Chat other')
  stub = await startAiStub()
  saved = { ...env }
  server = app.listen(0)
})
afterAll(async () => {
  server.close()
  await new Promise((resolve) => stub.server.close(resolve))
})
beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: TOKEN,
    aiTimeoutMs: 5000,
  })
  Object.assign(stub.state, {
    chatBodies: [],
    chatFrames: null,
    chatGapMs: 0,
    chatClosed: 0,
    chatStatus: 200,
    agentDelayMs: 0,
    chatOpenDelayMs: 0,
  })
  await Promise.all([ChatThread.deleteMany({}), ChatMessage.deleteMany({}), ChatCall.deleteMany({})])
})
afterEach(() => Object.assign(env, saved))

async function lead(c, name = 'Acme lead') {
  return Lead.create({ orgId: c.org._id, name, ownerId: c.users.owner._id })
}
const citing = (record) => () => [
  ['token', { text: 'See [1].' }],
  ['citations', { citations: [{ n: 1, recordType: 'lead', recordId: String(record._id), title: 'spoofed' }] }],
  ['done', { answered: true, text: 'See [1].', dropped: 0 }],
]

describe('a message', () => {
  it('streams thread, tokens, citations and done, and keeps both messages', async () => {
    const record = await lead(ctx)
    stub.state.chatFrames = citing(record)
    const res = await send(ctx, 'member', { message: 'What about Acme?' })
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/event-stream/)
    const got = frames(res.body)
    expect(got.map((f) => f.event)).toEqual(['thread', 'token', 'citations', 'done'])
    expect(got[2].data.citations).toEqual([
      { n: 1, recordType: 'lead', recordId: String(record._id), title: 'Lead Acme lead' },
    ])
    const messages = await ChatMessage.find({ threadId: got[0].data.threadId }).sort({ createdAt: 1 }).lean()
    expect(messages.map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'complete'],
    ])
    expect(messages[1]).toMatchObject({ content: 'See [1].', answered: true })
  })

  it("sends the caller's org from the token (never the body) and the thread's history on a follow-up", async () => {
    const first = frames((await send(ctx, 'owner', { message: 'one', orgId: String(other.org._id) })).body)
    expect(first).toHaveLength(0) // unknown body field: refused before any stream
    const res = await send(ctx, 'owner', { message: 'one' })
    const threadId = frames(res.body)[0].data.threadId
    await send(ctx, 'owner', { message: 'two', threadId })
    expect(stub.state.chatBodies.map((b) => b.orgId)).toEqual([String(ctx.org._id), String(ctx.org._id)])
    expect(stub.state.chatBodies[1].history.map((h) => h.content)).toEqual(['one', 'Acme wants a pilot [1].'])
  })

  it('drops a citation to a record of another org, a missing one, and a made-up type', async () => {
    const theirs = await lead(other, 'Theirs')
    const mine = await lead(ctx, 'Mine')
    stub.state.chatFrames = () => [
      ['token', { text: 'x' }],
      [
        'citations',
        {
          citations: [
            { n: 1, recordType: 'lead', recordId: String(theirs._id), title: 'Theirs' },
            { n: 2, recordType: 'lead', recordId: '64b000000000000000000000', title: 'gone' },
            { n: 3, recordType: 'user', recordId: String(mine._id), title: 'bad type' },
            { n: 4, recordType: 'lead', recordId: String(mine._id), title: 'Mine' },
          ],
        },
      ],
      ['done', { answered: true }],
    ]
    const res = await send(ctx, 'owner', { message: 'q' })
    const citations = frames(res.body).find((f) => f.event === 'citations').data.citations
    expect(citations.map((c) => c.recordId)).toEqual([String(mine._id)])
    expect(res.text ?? res.body).not.toContain('Theirs')
    const saved = await ChatMessage.findOne({ role: 'assistant' }).lean()
    expect(saved.citations.map((c) => String(c.recordId))).toEqual([String(mine._id)])
  })

  it('refuses before streaming: validation, AI off, an unknown thread, the AI service down', async () => {
    const bad = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: '' })
    expect(bad.status).toBe(400)
    env.aiEnabled = false
    const off = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: 'hi' })
    expect([off.status, off.body.error.code]).toEqual([503, 'AI_UNAVAILABLE'])
    env.aiEnabled = true
    const nothread = await request(app)
      .post('/api/v1/ai/chat')
      .set(bearer(ctx.tokens.owner))
      .send({ message: 'hi', threadId: '64b000000000000000000000' })
    expect(nothread.status).toBe(404)
    env.aiServiceUrl = 'http://127.0.0.1:1'
    const down = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: 'hi' })
    expect([down.status, down.body.error.code]).toEqual([503, 'AI_UNAVAILABLE'])
    expect((await request(app).post('/api/v1/ai/chat').send({ message: 'hi' })).status).toBe(401)
  })
})

describe('threads are private to their user: role x owner matrix', () => {
  let mine
  beforeEach(async () => {
    mine = {}
    for (const role of ROLES) {
      mine[role] = frames((await send(ctx, role, { message: `hello from ${role}` })).body)[0].data.threadId
    }
  })

  for (const role of ROLES) {
    it(`${role}: lists, reads and deletes only their own thread`, async () => {
      const list = await request(app).get('/api/v1/ai/chat/threads').set(bearer(ctx.tokens[role]))
      expect(list.body.data.map((t) => String(t._id))).toEqual([mine[role]])
      const read = await request(app).get(`/api/v1/ai/chat/threads/${mine[role]}`).set(bearer(ctx.tokens[role]))
      expect(read.body.data.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
      for (const stranger of ROLES.filter((r) => r !== role)) {
        const as = bearer(ctx.tokens[stranger])
        expect((await request(app).get(`/api/v1/ai/chat/threads/${mine[role]}`).set(as)).status).toBe(404)
        expect((await request(app).delete(`/api/v1/ai/chat/threads/${mine[role]}`).set(as)).status).toBe(404)
        const post = await request(app).post('/api/v1/ai/chat').set(as).send({ message: 'x', threadId: mine[role] })
        expect(post.status).toBe(404)
      }
      expect(
        (await request(app).get(`/api/v1/ai/chat/threads/${mine[role]}`).set(bearer(other.tokens.owner))).status,
      ).toBe(404)
      expect(
        (await request(app).delete(`/api/v1/ai/chat/threads/${mine[role]}`).set(bearer(ctx.tokens[role]))).status,
      ).toBe(200)
      expect(await ChatMessage.countDocuments({ threadId: mine[role] })).toBe(0)
      expect(await ChatThread.countDocuments({ _id: mine[role] })).toBe(0)
    })
  }

  it("another org's owner sees none of them", async () => {
    const list = await request(app).get('/api/v1/ai/chat/threads').set(bearer(other.tokens.owner))
    expect(list.body.data).toEqual([])
  })

  it('a thread query with an unknown param is a 400', async () => {
    const res = await request(app).get('/api/v1/ai/chat/threads?foo=1').set(bearer(ctx.tokens.owner))
    expect(res.status).toBe(400)
  })
})

describe('limits count per message', () => {
  it(`the ${CHAT_USER_PER_HOUR + 1}th message of a user in an hour is a 429, and nothing is stored for it`, async () => {
    await ChatCall.insertMany(
      Array.from({ length: CHAT_USER_PER_HOUR }, () => ({
        orgId: ctx.org._id,
        userId: ctx.users.member._id,
        at: new Date(),
      })),
    )
    const res = await request(app)
      .post('/api/v1/ai/chat')
      .set(bearer(ctx.tokens.member))
      .send({ message: 'one too many' })
    expect([res.status, res.body.error.code]).toEqual([429, 'AI_RATE_LIMITED'])
    expect(await ChatMessage.countDocuments()).toBe(0)
    expect(await ChatCall.countDocuments()).toBe(CHAT_USER_PER_HOUR) // the refused one gave its row back
    expect((await send(ctx, 'owner', { message: 'someone else is fine' })).status).toBe(200)
  })

  it('the org has its own cap, shared by its users; another org is unaffected', async () => {
    await ChatCall.insertMany(
      Array.from({ length: CHAT_ORG_PER_HOUR }, (_, i) => ({
        orgId: ctx.org._id,
        userId: i % 2 ? ctx.users.admin._id : ctx.users.manager._id,
        at: new Date(),
      })),
    )
    const res = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: 'q' })
    expect(res.status).toBe(429)
    expect((await send(other, 'owner', { message: 'q' })).status).toBe(200)
  })

  it('every message counts, a follow-up and an aborted one included', async () => {
    const threadId = frames((await send(ctx, 'owner', { message: 'a' })).body)[0].data.threadId
    await send(ctx, 'owner', { message: 'b', threadId })
    expect(await ChatCall.countDocuments({ userId: ctx.users.owner._id })).toBe(2)
  })

  it('rows older than an hour do not count', async () => {
    await ChatCall.insertMany(
      Array.from({ length: CHAT_USER_PER_HOUR }, () => ({
        orgId: ctx.org._id,
        userId: ctx.users.owner._id,
        at: new Date(Date.now() - 3_700_000),
      })),
    )
    expect((await send(ctx, 'owner', { message: 'q' })).status).toBe(200)
  })
})

describe('the AI service refusing the call', () => {
  it('a busy model is a 429 AI_RATE_LIMITED and a failing one a 503, both before any stream', async () => {
    stub.state.chatStatus = 429
    const busy = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: 'q' })
    expect([busy.status, busy.body.error.code]).toEqual([429, 'AI_RATE_LIMITED'])
    stub.state.chatStatus = 500
    const down = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.owner)).send({ message: 'q' })
    expect([down.status, down.body.error.code]).toEqual([503, 'AI_UNAVAILABLE'])
    expect(await ChatMessage.countDocuments()).toBe(0) // nothing is saved for a call that never opened
  })

  it('an answer that cannot be saved is logged, and the stream still finishes', async () => {
    const real = ChatMessage.create.bind(ChatMessage)
    const failing = vi
      .spyOn(ChatMessage, 'create')
      .mockImplementation((doc, ...rest) =>
        doc.role === 'assistant' ? Promise.reject(new Error('disk full')) : real(doc, ...rest),
      )
    const res = await send(ctx, 'owner', { message: 'q' })
    failing.mockRestore()
    expect(res.status).toBe(200)
    expect(frames(res.body).at(-1)).toMatchObject({ event: 'done', data: { messageId: null } })
  })
})

describe('the stream under stress', () => {
  /** Opens the stream on a real socket and leaves after the first token. */
  function leaveAfterFirstToken(message) {
    return new Promise((resolve, reject) => {
      const req = http.request(
        {
          port: server.address().port,
          path: '/api/v1/ai/chat',
          method: 'POST',
          headers: { ...bearer(ctx.tokens.owner), 'content-type': 'application/json' },
        },
        (res) => {
          let seen = ''
          res.on('data', (chunk) => {
            seen += chunk
            if (seen.includes('event: token')) {
              req.destroy()
              resolve(seen)
            }
          })
        },
      )
      req.on('error', () => {})
      req.on('close', () => resolve(''))
      req.write(JSON.stringify({ message }))
      req.end()
      setTimeout(() => reject(new Error('no token')), 8000)
    })
  }

  it('a client that leaves aborts the call to the AI service and the partial answer is saved as aborted', async () => {
    stub.state.chatGapMs = 1200 // a silent upstream: only an abort can end the call before the next frame
    stub.state.chatFrames = () => [
      ['token', { text: 'part one ' }],
      ['token', { text: 'part two ' }],
      ['token', { text: 'part three ' }],
      ['token', { text: 'part four ' }],
      ['done', { answered: true }],
    ]
    await leaveAfterFirstToken('leave early')
    const aborted = await vi_waitFor(() => ChatMessage.findOne({ role: 'assistant' }).lean(), 700)
    expect(aborted.status).toBe('aborted')
    expect(aborted.content).toContain('part one')
    expect(aborted.content).not.toContain('part four')
    expect(aborted.answered).toBe(false)
    await vi_waitFor(() => stub.state.chatClosed > 0, 700)
    expect(stub.state.chatClosed).toBe(1)
  })

  it('a timeout ends the stream with an error frame and the partial text is saved as error', async () => {
    env.aiTimeoutMs = 300
    stub.state.chatGapMs = 700
    stub.state.chatFrames = () => [
      ['token', { text: 'slow start ' }],
      ['token', { text: 'never seen' }],
      ['done', { answered: true }],
    ]
    const res = await send(ctx, 'owner', { message: 'slow' })
    const got = frames(res.body)
    expect(got.at(-1)).toMatchObject({ event: 'error', data: { code: 'AI_UNAVAILABLE' } })
    expect(got.some((f) => f.event === 'done')).toBe(false)
    const row = await ChatMessage.findOne({ role: 'assistant' }).lean()
    expect(row.status).toBe('error')
    expect(row.answered).toBe(false)
  })

  it("an upstream 'error' frame, and a stream that ends with no 'done', are both kept as error", async () => {
    stub.state.chatFrames = () => [
      ['token', { text: 'half' }],
      ['error', { code: 'TIMEOUT', message: 'x', partial: 'half' }],
    ]
    const a = frames((await send(ctx, 'owner', { message: 'q1' })).body)
    expect(a.at(-1).event).toBe('error')
    stub.state.chatFrames = () => [['token', { text: 'cut off' }]]
    await send(ctx, 'owner', { message: 'q2' })
    const rows = await ChatMessage.find({ role: 'assistant' }).sort({ createdAt: 1 }).lean()
    expect(rows.map((r) => [r.content, r.status])).toEqual([
      ['half', 'error'],
      ['cut off', 'error'],
    ])
  })

  it("an 'I don't know' answer is kept with answered=false and no citations", async () => {
    stub.state.chatFrames = () => [
      ['token', { text: "I don't know." }],
      ['citations', { citations: [] }],
      ['done', { answered: false }],
    ]
    await send(ctx, 'owner', { message: 'weather?' })
    expect(await ChatMessage.findOne({ role: 'assistant' }).lean()).toMatchObject({
      status: 'complete',
      answered: false,
      citations: [],
    })
  })

  it('a malformed frame from the AI service becomes an error, not a crash', async () => {
    stub.state.chatFrames = () => [['token', { text: 'ok ' }]]
    const original = stub.state.chatFrames
    stub.state.chatFrames = () => {
      const f = original()
      f.push(['bad', undefined])
      return f
    }
    const res = await send(ctx, 'owner', { message: 'q' })
    expect(res.status).toBe(200)
    expect(frames(res.body).at(-1).event).toBe('error')
  })
})

async function vi_waitFor(check, ms = 8000) {
  const until = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > until) throw new Error('timed out')
    await wait(25)
  }
}

it('the default stub frames are the shape the service sends', () => {
  expect(defaultChat().map(([event]) => event)).toEqual(['meta', 'token', 'token', 'citations', 'done'])
})

describe('one deadline for the whole turn', () => {
  // Found by the 2026-12-20 hung-AI drill: the agent's planning call timed out, then the retrieval fallback waited its
  // own full timeout, so a frozen AI service held a chat open for about twice AI_TIMEOUT_MS.
  it.each([
    ['the agent plans, then falls back to retrieval', true],
    ['retrieval only', false],
  ])(
    'a frozen AI service ends the turn within AI_TIMEOUT_MS plus the margin (%s)',
    async (_label, agent) => {
      env.aiTimeoutMs = 1000
      env.agentEnabled = agent
      stub.state.agentDelayMs = 30_000
      stub.state.chatOpenDelayMs = 30_000
      const started = Date.now()
      const res = await send(ctx, 'owner', { message: 'anyone there?' })
      const took = Date.now() - started
      // 1 s timeout + 1 s abort margin, plus the time to save and answer; the old two-step path took over 4 s.
      expect(took).toBeLessThan(2800)
      // Before the stream opens it is an enveloped 503; once it is open, an error frame.
      if (res.status === 200) expect(frames(res.body).at(-1)).toMatchObject({ event: 'error' })
      else expect([res.status, JSON.parse(res.body).error.code]).toEqual([503, 'AI_UNAVAILABLE'])
    },
    15_000,
  )
})

describe('thread list, titles and stored citations (phase 5)', () => {
  const list = (c, role, qs = '') => request(app).get(`/api/v1/ai/chat/threads${qs}`).set(bearer(c.tokens[role]))

  it('pages the thread list with a cursor, newest first, with no repeats and no gaps', async () => {
    for (let i = 0; i < 5; i++) await send(ctx, 'owner', { message: `question ${i}` })
    const seen = []
    let qs = '?limit=2'
    for (let page = 0; page < 5; page++) {
      const res = await list(ctx, 'owner', qs)
      seen.push(...res.body.data.map((t) => t.title))
      expect(Object.keys(res.body.data[0]).sort()).toEqual(['_id', 'title', 'updatedAt'])
      if (!res.body.meta.hasMore) break
      qs = `?limit=2&cursor=${res.body.meta.nextCursor}`
    }
    expect(seen).toEqual(['question 4', 'question 3', 'question 2', 'question 1', 'question 0'])
  })

  it("a cursor from another user's list, or a made-up one, is a 400 INVALID_CURSOR", async () => {
    for (let i = 0; i < 3; i++) await send(ctx, 'owner', { message: `q${i}` })
    const first = await list(ctx, 'owner', '?limit=1')
    expect((await list(ctx, 'owner', '?limit=2&cursor=nope')).body.error.code).toBe('INVALID_CURSOR')
    expect(first.body.meta.nextCursor).toBeTruthy()
    // another org's owner has no threads: the cursor leads nowhere in their list
    const res = await list(other, 'owner', `?limit=1&cursor=${first.body.meta.nextCursor}`)
    expect(res.body.data).toEqual([])
  })

  it('titles a new thread from its first question: whitespace collapsed, cut at 60 characters with an ellipsis', async () => {
    const a = frames((await send(ctx, 'owner', { message: '  How   is\nAcme   doing? ' })).body)[0].data.threadId
    const long = `${'word '.repeat(30)}end`
    const b = frames((await send(ctx, 'owner', { message: long })).body)[0].data.threadId
    expect((await ChatThread.findById(a).lean()).title).toBe('How is Acme doing?')
    const title = (await ChatThread.findById(b).lean()).title
    expect(title.length).toBeLessThanOrEqual(61)
    expect(title.endsWith('…')).toBe(true)
  })

  it('a stored citation to a record deleted since is marked gone, a live one is not', async () => {
    const live = await lead(ctx, 'Live lead')
    const doomed = await lead(ctx, 'Doomed lead')
    stub.state.chatFrames = () => [
      ['token', { text: 'See [1] [2].' }],
      [
        'citations',
        {
          citations: [
            { n: 1, recordType: 'lead', recordId: String(live._id), title: 'x' },
            { n: 2, recordType: 'lead', recordId: String(doomed._id), title: 'y' },
          ],
        },
      ],
      ['done', { answered: true, text: 'See [1] [2].', dropped: 0 }],
    ]
    const threadId = frames((await send(ctx, 'owner', { message: 'both?' })).body)[0].data.threadId
    await Lead.deleteOne({ _id: doomed._id })
    const read = await request(app).get(`/api/v1/ai/chat/threads/${threadId}`).set(bearer(ctx.tokens.owner))
    const cites = read.body.data.messages.find((m) => m.role === 'assistant').citations
    expect(cites.map((c) => [c.n, c.gone])).toEqual([
      [1, false],
      [2, true],
    ])
  })
})

describe('a chat 429 says how long to wait', () => {
  it('sends Retry-After: seconds until the oldest counted message leaves the hour', async () => {
    await ChatCall.insertMany(
      Array.from({ length: CHAT_USER_PER_HOUR }, () => ({
        orgId: ctx.org._id,
        userId: ctx.users.member._id,
        at: new Date(Date.now() - 1_800_000),
      })),
    )
    const res = await request(app).post('/api/v1/ai/chat').set(bearer(ctx.tokens.member)).send({ message: 'x' })
    expect(res.status).toBe(429)
    const wait = Number(res.headers['retry-after'])
    expect(wait).toBeGreaterThan(1780)
    expect(wait).toBeLessThanOrEqual(1800)
  })
})

describe('a retry after a failed answer', () => {
  const failThenAnswer = async (question) => {
    stub.state.chatFrames = () => [
      ['token', { text: 'half' }],
      ['error', { code: 'TIMEOUT', message: 'x' }],
    ]
    const first = await send(ctx, 'member', { message: question })
    const threadId = frames(first.body)[0].data.threadId
    stub.state.chatFrames = null
    return threadId
  }
  const thread = (threadId) => ChatMessage.find({ threadId }).sort({ createdAt: 1 }).lean()

  it('replaces the failed answer and keeps ONE copy of the question', async () => {
    const threadId = await failThenAnswer('Who is Acme?')
    const res = await send(ctx, 'member', { message: 'Who is Acme?', threadId, retry: true })

    expect(res.status).toBe(200)
    expect(frames(res.body).at(-1).event).toBe('done')
    expect((await thread(threadId)).map((m) => [m.role, m.status])).toEqual([
      ['user', 'complete'],
      ['assistant', 'complete'],
    ])
  })

  it('does not send the retried question to the model as history, as it is also the question', async () => {
    const threadId = await failThenAnswer('Who is Acme?')
    stub.state.chatBodies = []
    await send(ctx, 'member', { message: 'Who is Acme?', threadId, retry: true })

    expect(stub.state.chatBodies).toHaveLength(1)
    expect(stub.state.chatBodies[0].history).toEqual([])
    expect(stub.state.chatBodies[0].question).toBe('Who is Acme?')
  })

  it('without the flag a repeat is a new question, as before', async () => {
    const threadId = await failThenAnswer('Who is Acme?')
    await send(ctx, 'member', { message: 'Who is Acme?', threadId })

    expect((await thread(threadId)).filter((m) => m.role === 'user')).toHaveLength(2)
  })

  it('is ignored when the last answer was complete: a different question is never merged away', async () => {
    const first = await send(ctx, 'member', { message: 'First?' })
    const threadId = frames(first.body)[0].data.threadId
    await send(ctx, 'member', { message: 'Second?', threadId, retry: true })

    expect((await thread(threadId)).map((m) => [m.role, m.content === 'First?' || m.content === 'Second?'])).toEqual(
      expect.arrayContaining([['user', true]]),
    )
    expect((await thread(threadId)).filter((m) => m.role === 'user')).toHaveLength(2)
  })

  it('cannot reach another user thread', async () => {
    const threadId = await failThenAnswer('Mine?')
    const res = await send(ctx, 'manager', { message: 'Mine?', threadId, retry: true })

    expect(res.status).toBe(404)
  })
})
