// Thumbs up/down on a chat answer, kept as an org-scoped eval case (question, answer, cited ids, rating, note) for
// phase 8. Only the caller's own assistant messages take feedback; anything else is a 404. It goes with its thread.
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { ChatCall, ChatMessage, ChatThread } from '../src/models/Chat.js'
import { ChatFeedback } from '../src/models/ChatFeedback.js'
import { startAiStub } from './aiStub.js'
import { bearer, ROLES, seedOrg } from './helpers.js'

let ctx, other, stub, server
const sse = (res, cb) => {
  let data = ''
  res.on('data', (c) => (data += c))
  res.on('end', () => cb(null, data))
}
const ask = async (c, role, message = 'What about Acme?') => {
  const res = await request(app)
    .post('/api/v1/ai/chat')
    .set(bearer(c.tokens[role]))
    .buffer(true)
    .parse(sse)
    .send({ message })
  const threadId = /"threadId":"(\w+)"/.exec(res.body)[1]
  const messages = await ChatMessage.find({ threadId }).sort({ createdAt: 1 }).lean()
  return { threadId, user: messages[0], assistant: messages[1] }
}
const rate = (c, role, id, body) =>
  request(app).post(`/api/v1/ai/chat/messages/${id}/feedback`).set(bearer(c.tokens[role])).send(body)

beforeAll(async () => {
  ctx = await seedOrg('Feedback')
  other = await seedOrg('Feedback other')
  stub = await startAiStub()
  server = app.listen(0)
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
})
afterAll(async () => {
  server.close()
  await new Promise((resolve) => stub.server.close(resolve))
})
beforeEach(() =>
  Promise.all([
    ChatThread.deleteMany({}),
    ChatMessage.deleteMany({}),
    ChatCall.deleteMany({}),
    ChatFeedback.deleteMany({}),
  ]),
)

describe('feedback on an answer', () => {
  for (const role of ROLES) {
    it(`${role}: rates their own answer; it is stored with the question and the org`, async () => {
      const { assistant, user } = await ask(ctx, role)
      const res = await rate(ctx, role, assistant._id, { rating: 'down', note: '  wrong deal  ' })
      expect(res.status).toBe(200)
      const row = await ChatFeedback.findOne({ messageId: assistant._id }).lean()
      expect(row).toMatchObject({
        orgId: ctx.org._id,
        userId: ctx.users[role]._id,
        rating: 'down',
        note: 'wrong deal',
        question: user.content,
        answer: assistant.content,
      })
    })
  }

  it('a second rating replaces the first (one per message and user); a note is optional', async () => {
    const { assistant } = await ask(ctx, 'owner')
    await rate(ctx, 'owner', assistant._id, { rating: 'down', note: 'bad' })
    await rate(ctx, 'owner', assistant._id, { rating: 'up' })
    const rows = await ChatFeedback.find({ messageId: assistant._id }).lean()
    expect(rows).toHaveLength(1)
    expect(rows[0].rating).toBe('up')
    expect(rows[0].note ?? '').toBe('')
  })

  it('a user message is a 404', async () => {
    const { user } = await ask(ctx, 'owner')
    expect((await rate(ctx, 'owner', user._id, { rating: 'up' })).status).toBe(404)
    expect(await ChatFeedback.countDocuments()).toBe(0)
  })

  it("another user's answer in the same org, another org's answer and an unknown id are 404", async () => {
    const { assistant } = await ask(ctx, 'member')
    expect((await rate(ctx, 'owner', assistant._id, { rating: 'up' })).status).toBe(404)
    expect((await rate(other, 'owner', assistant._id, { rating: 'up' })).status).toBe(404)
    expect((await rate(ctx, 'member', '64b7f0c2a1b2c3d4e5f60718', { rating: 'up' })).status).toBe(404)
    expect(await ChatFeedback.countDocuments()).toBe(0)
  })

  it('validates: a rating outside up/down, a note over 500 characters, an unknown field are 400', async () => {
    const { assistant } = await ask(ctx, 'owner')
    expect((await rate(ctx, 'owner', assistant._id, { rating: 'meh' })).status).toBe(400)
    expect((await rate(ctx, 'owner', assistant._id, { rating: 'up', note: 'x'.repeat(501) })).status).toBe(400)
    expect((await rate(ctx, 'owner', assistant._id, { rating: 'up', orgId: String(other.org._id) })).status).toBe(400)
    expect((await rate(ctx, 'owner', 'not-an-id', { rating: 'up' })).status).toBe(400)
  })

  it('needs a session and ai:use', async () => {
    const { assistant } = await ask(ctx, 'owner')
    const res = await request(app).post(`/api/v1/ai/chat/messages/${assistant._id}/feedback`).send({ rating: 'up' })
    expect(res.status).toBe(401)
  })

  it('DELETE takes the rating back, only the caller’s own', async () => {
    const { assistant } = await ask(ctx, 'member')
    await rate(ctx, 'member', assistant._id, { rating: 'up' })
    const url = `/api/v1/ai/chat/messages/${assistant._id}/feedback`
    expect((await request(app).delete(url).set(bearer(ctx.tokens.owner))).status).toBe(404)
    expect(await ChatFeedback.countDocuments()).toBe(1)
    expect((await request(app).delete(url).set(bearer(ctx.tokens.member))).status).toBe(200)
    expect(await ChatFeedback.countDocuments()).toBe(0)
  })

  it('deleting the thread deletes its feedback (no copy of a deleted conversation is kept)', async () => {
    const { assistant, threadId } = await ask(ctx, 'owner')
    await rate(ctx, 'owner', assistant._id, { rating: 'up' })
    await request(app).delete(`/api/v1/ai/chat/threads/${threadId}`).set(bearer(ctx.tokens.owner))
    expect(await ChatFeedback.countDocuments()).toBe(0)
  })

  it('the thread read says what the caller rated', async () => {
    const { assistant, threadId } = await ask(ctx, 'owner')
    await rate(ctx, 'owner', assistant._id, { rating: 'down', note: 'nope' })
    const res = await request(app).get(`/api/v1/ai/chat/threads/${threadId}`).set(bearer(ctx.tokens.owner))
    const msg = res.body.data.messages.find((m) => m.role === 'assistant')
    expect(msg.feedback).toEqual({ rating: 'down', note: 'nope' })
    expect(res.body.data.messages.find((m) => m.role === 'user').feedback).toBeUndefined()
  })
})
