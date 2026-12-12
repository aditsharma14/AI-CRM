// The real API's half of the demo contract (../../contracts/shape.js): every endpoint the GitHub Pages demo imitates
// is called here with full and minimal records, and each response must match contracts/api-shapes.json exactly.
// The frontend checks the demo against the same file, so a shape can't change on one side only.
// After an intended API change: UPDATE_CONTRACT=1 npx vitest run tests/api-contract.test.js, then review the diff.
import { readFileSync, writeFileSync } from 'node:fs'

import mongoose from 'mongoose'
import request from 'supertest'
import { beforeAll, describe, expect, it, vi } from 'vitest'

import { checkShape, mergeShapes, shapeOf } from '../../contracts/shape.js'
import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Organization from '../src/models/Organization.js'
import WebhookDelivery from '../src/models/WebhookDelivery.js'
import { resetAiBriefState } from '../src/services/aiBriefService.js'
import { drain } from '../src/services/aiJobService.js'
import { drainScores, enqueueScore } from '../src/services/leadScoreService.js'
import { answerStep, startAiStub, toolCalls } from './aiStub.js'
import { asRefreshCookie, createUserWithPassword, refreshCookieFrom } from './factories.js'

const CONTRACT = new URL('../../contracts/api-shapes.json', import.meta.url)
const STREAM_CONTRACT = new URL('../../contracts/chat-stream.json', import.meta.url)
const UPDATE = process.env.UPDATE_CONTRACT === '1'
// Objects keyed by data, not by field name: the contract says "any key, values of this shape".
const MAPS = { 'GET /dashboard/overview': ['data', 'leadsByStatus'] }

/** Replaces the object at `path` in a shape with { $map: <its values' merged shape> }. */
function asMap(shape, [key, ...rest]) {
  if (rest.length) return { ...shape, [key]: asMap(shape[key], rest) }
  return { ...shape, [key]: { $map: Object.values(shape[key]).reduce(mergeShapes) } }
}

/** endpoint ("METHOD /path/:param") -> response bodies seen */
const samples = new Map()
/** chat event name -> the data objects the real stream sent (the SSE half of the contract) */
const streamSamples = new Map()
let token = ''
let cookie = ''

/** One call as the signed-in owner (or `as`), recorded under `endpoint`, whose status must be `status`. */
async function hit(
  endpoint,
  status,
  { path, body, query, as = token, withCookie = false, method: verb, contentType } = {},
) {
  const [first, template] = endpoint.split(' ')
  const method = verb ?? (template ? first : 'GET')
  const req = request(app)[method.toLowerCase()](`/api/v1${path ?? template}`)
  if (as) req.set('Authorization', `Bearer ${as}`)
  if (withCookie) req.set('Cookie', cookie)
  if (contentType) req.set('Content-Type', contentType)
  if (query) req.query(query)
  const res = await (body === undefined ? req : req.send(body))
  expect(res.status, `${endpoint} -> ${JSON.stringify(res.body)}`).toBe(status)
  samples.set(endpoint, [...(samples.get(endpoint) ?? []), res.body])
  return res
}
const dataOf = async (...args) => (await hit(...args)).body.data

// Console noise from the dev-only invite/reset link logs isn't part of any response.
vi.spyOn(console, 'log').mockImplementation(() => {})

beforeAll(async () => {
  const email = `contract.${Date.now()}@contract.test`
  const reg = await request(app)
    .post('/api/v1/auth/register-org')
    .send({ orgName: 'Contract Co', name: 'Asha Owner', email, password: 'password123' })
  const orgId = reg.body.data.user.org.id
  await Organization.updateOne({ _id: orgId }, { currency: 'INR' })
  const member = await createUserWithPassword({ _id: orgId }, { role: 'member' })

  // ---- auth (the session endpoints the demo answers)
  const login = await hit('POST /auth/login', 200, { as: '', body: { email, password: 'password123' } })
  token = login.body.data.accessToken
  cookie = asRefreshCookie(refreshCookieFrom(login))
  // Both before and after the avatar is set, so avatarUrl is string|null in both responses.
  for (let round = 0; round < 2; round += 1) {
    const refreshed = await hit('POST /auth/refresh', 200, { as: '', withCookie: true })
    token = refreshed.body.data.accessToken
    cookie = asRefreshCookie(refreshCookieFrom(refreshed))
    if (round === 0) {
      await request(app)
        .patch('/api/v1/org/me')
        .set('Authorization', `Bearer ${token}`)
        .send({ avatarUrl: 'https://example.com/asha.png' })
      await hit('POST /auth/login', 200, { as: '', body: { email, password: 'password123' } })
    }
  }
  const memberLogin = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: member.email, password: member.password })
  const memberToken = memberLogin.body.data.accessToken

  // ---- org reads
  await request(app).post('/api/v1/org/teams').set('Authorization', `Bearer ${token}`).send({ name: 'West zone' })
  await hit('GET /org', 200)
  await hit('GET /org/members', 200)
  await hit('GET /org/teams', 200)
  await hit('GET /org/pipeline-stages', 200)
  await request(app)
    .post('/api/v1/org/email-templates')
    .set('Authorization', `Bearer ${token}`)
    .send({ name: 'Follow-up', subject: 'Following up', body: 'Hi {{name}}' })
  await hit('GET /org/email-templates', 200)
  await hit('GET /config', 200, { as: '' })

  // ---- integrations: webhook endpoints and their delivery log
  const hook = await dataOf('POST /integrations/webhooks', 201, {
    body: {
      url: 'https://93.184.216.34/hooks/nimbus',
      events: ['lead.created', 'deal.stage_changed'],
      description: 'CRM sync',
    },
  })
  const hookPath = `/integrations/webhooks/${hook._id}`
  await hit('GET /integrations/webhooks', 200)
  await hit('PATCH /integrations/webhooks/:id', 200, { path: hookPath, body: { description: 'CRM sync (prod)' } })
  await hit('POST /integrations/webhooks/:id/rotate-secret', 200, {
    path: `${hookPath}/rotate-secret`,
    body: { overlapHours: 1 },
  })
  const oid = () => new mongoose.Types.ObjectId()
  const delivery = (fields) =>
    WebhookDelivery.create({
      orgId,
      endpointId: hook._id,
      eventId: oid(),
      eventType: 'lead.created',
      aggregateId: oid(),
      version: 1,
      body: '{}',
      ...fields,
    })
  const dead = await delivery({
    state: 'dead',
    attempts: 6,
    lastStatus: 500,
    lastError: 'HTTP 500',
    finishedAt: new Date(),
    attemptLog: [{ at: new Date(), status: 500, latencyMs: 41, error: 'HTTP 500' }],
  })
  await delivery({
    state: 'done',
    attempts: 1,
    lastStatus: 200,
    finishedAt: new Date(),
    expireAt: new Date(Date.now() + 86_400_000),
    attemptLog: [{ at: new Date(), status: 200, latencyMs: 12, error: null }],
  })
  await hit('GET /integrations/webhooks/:id/deliveries', 200, { path: `${hookPath}/deliveries` })
  await hit('POST /integrations/webhooks/:id/deliveries/:deliveryId/redeliver', 200, {
    path: `${hookPath}/deliveries/${dead._id}/redeliver`,
  })
  await hit('DELETE /integrations/webhooks/:id', 200, { path: hookPath })

  // ---- CSV import (a job a worker runs) and the preview in front of it
  const upload = await dataOf('POST /imports', 201, {
    query: { resource: 'lead', filename: 'people.csv' },
    contentType: 'text/csv',
    body: 'Name,Email\nAda Lovelace,ada@contract.test\n,missing@contract.test',
  })
  const importPath = `/imports/${upload._id}`
  const mapping = { name: 'Name', email: 'Email' }
  await hit('POST /imports/:id/preview', 200, { path: `${importPath}/preview`, body: { mapping } })
  await hit('POST /imports/:id/apply', 200, { path: `${importPath}/apply`, body: { mapping, dryRun: true } })
  await hit('POST /imports/:id/apply', 202, { path: `${importPath}/apply`, body: { mapping } })
  await hit('GET /imports/:id', 200, { path: importPath })

  // ---- companies, contacts
  const company = await dataOf('POST /companies', 201, {
    body: { name: 'Sahyadri Traders', domain: 'sahyadri.example', industry: 'Retail', size: '11-50' },
  })
  const bare = await dataOf('POST /companies', 201, { body: { name: 'Bare Co' } })
  await hit('GET /companies', 200)
  await hit('GET /companies/:id', 200, { path: `/companies/${company._id}` })
  await hit('PATCH /companies/:id', 200, { path: `/companies/${company._id}`, body: { industry: 'Wholesale' } })
  await hit('GET /companies/:id', 200, { path: `/companies/${bare._id}` })
  await hit('DELETE /companies/:id', 200, { path: `/companies/${bare._id}` })

  const contact = await dataOf('POST /contacts', 201, {
    body: {
      name: 'Meera Kulkarni',
      email: 'meera@sahyadri.example',
      phone: '+91 98200 11111',
      title: 'Purchase head',
      companyId: company._id,
      tags: ['decision-maker'],
    },
  })
  const bareContact = await dataOf('POST /contacts', 201, { body: { name: 'Walk-in' } })
  await hit('GET /contacts', 200)
  await hit('GET /contacts/:id', 200, { path: `/contacts/${contact._id}` })
  await hit('PATCH /contacts/:id', 200, { path: `/contacts/${contact._id}`, body: { title: 'Director' } })
  await hit('GET /contacts/:id', 200, { path: `/contacts/${bareContact._id}` })
  await hit('DELETE /contacts/:id', 200, { path: `/contacts/${bareContact._id}` })

  // ---- leads, convert
  const lead = await dataOf('POST /leads', 201, {
    body: {
      name: 'Ravi Deshpande (Sahyadri)',
      email: 'ravi@example.in',
      phone: '+91 98220 22222',
      source: 'IndiaMART',
      status: 'qualified',
      companyId: company._id,
    },
  })
  const toConvert = await dataOf('POST /leads', 201, { body: { name: 'Convert me', companyId: company._id } })
  const bareLead = await dataOf('POST /leads', 201, { body: { name: 'Bare lead' } })
  const converted = await dataOf('POST /leads/:id/convert', 201, {
    path: `/leads/${toConvert._id}/convert`,
    body: { title: 'Convert me deal', value: 150000 },
  })
  await hit('GET /leads', 200)
  await hit('GET /leads', 200, { query: { limit: 1 } }) // a page with a nextCursor; the one above ends with null
  await hit('GET /leads/:id', 200, { path: `/leads/${lead._id}` })
  await hit('PATCH /leads/:id', 200, { path: `/leads/${lead._id}`, body: { status: 'contacted' } })
  await hit('GET /leads/:id', 200, { path: `/leads/${bareLead._id}` })
  await hit('DELETE /leads/:id', 200, { path: `/leads/${bareLead._id}` })

  // ---- deals, move-stage with a close
  const deal = await dataOf('POST /deals', 201, {
    body: {
      title: 'Sahyadri annual stationery contract',
      value: 480000,
      probability: 60,
      stageKey: 'proposal',
      companyId: company._id,
      contactIds: [contact._id],
    },
  })
  const bareDeal = await dataOf('POST /deals', 201, { body: { title: 'Bare deal', value: 0 } })
  await hit('PATCH /deals/:id/move-stage', 200, {
    path: `/deals/${deal._id}/move-stage`,
    body: { stageKey: 'won', wonLostReason: 'Best price' },
  })
  await hit('PATCH /deals/:id/move-stage', 200, {
    path: `/deals/${bareDeal._id}/move-stage`,
    body: { stageKey: 'new' },
  })
  // A deal that came from a lead keeps convertedFromLeadId through every write.
  await hit('PATCH /deals/:id/move-stage', 200, {
    path: `/deals/${converted._id}/move-stage`,
    body: { stageKey: 'qualified' },
  })
  await hit('PATCH /deals/:id', 200, { path: `/deals/${converted._id}`, body: { probability: 30 } })
  await hit('GET /deals/:id', 200, { path: `/deals/${converted._id}` })
  await hit('GET /deals', 200)
  await hit('GET /deals', 200, { query: { limit: 1 } })
  await hit('GET /deals/board', 200)
  await hit('GET /deals/board', 200, { query: { ownerId: deal.ownerId } })
  await hit('GET /deals/:id', 200, { path: `/deals/${deal._id}` })
  await hit('PATCH /deals/:id', 200, { path: `/deals/${deal._id}`, body: { probability: 100 } })
  await hit('GET /deals/:id', 200, { path: `/deals/${bareDeal._id}` })
  await hit('DELETE /deals/:id', 200, { path: `/deals/${bareDeal._id}` })

  // ---- activities (task and event), notes
  const task = await dataOf('POST /activities', 201, {
    body: {
      type: 'task',
      title: 'Send revised quote',
      description: 'With the GST breakup',
      priority: 'high',
      dueDate: '2026-11-05T10:00:00.000Z',
      linkedTo: { entityType: 'deal', entityId: deal._id },
    },
  })
  await hit('POST /activities', 201, {
    body: {
      type: 'meeting',
      title: 'Site visit',
      startAt: '2026-11-06T05:30:00.000Z',
      endAt: '2026-11-06T06:30:00.000Z',
      allDay: false,
    },
  })
  const bareTask = await dataOf('POST /activities', 201, { body: { type: 'call', title: 'Call back' } })
  await hit('GET /activities', 200)
  await hit('GET /activities/:id', 200, { path: `/activities/${task._id}` })
  await hit('PATCH /activities/:id', 200, { path: `/activities/${task._id}`, body: { priority: 'medium' } })
  await hit('PATCH /activities/:id/toggle-status', 200, { path: `/activities/${task._id}/toggle-status` })
  await hit('GET /activities/:id', 200, { path: `/activities/${bareTask._id}` })
  await hit('DELETE /activities/:id', 200, { path: `/activities/${bareTask._id}` })

  const note = await dataOf('POST /notes', 201, {
    body: { entityType: 'deal', entityId: deal._id, body: 'Wants delivery before Diwali.' },
  })
  const extra = await dataOf('POST /notes', 201, { body: { entityType: 'deal', entityId: deal._id, body: 'Second' } })
  await hit('POST /notes', 201, {
    as: memberToken,
    body: { entityType: 'deal', entityId: deal._id, body: 'Called them back.' },
  })
  await hit('GET /notes', 200, { query: { entityType: 'deal', entityId: deal._id } })
  await hit('PATCH /notes/:id', 200, { path: `/notes/${note._id}`, body: { body: 'Wants delivery before Diwali!' } })
  await hit('DELETE /notes/:id', 200, { path: `/notes/${extra._id}` })

  // ---- insights, notifications
  await hit('GET /dashboard/overview', 200)
  await hit('GET /dashboard/reports', 200)
  // Minimal records that match too, so search's optional fields are optional in the contract.
  for (const [path, body] of [
    ['/leads', { name: 'Sahyadri walk-in' }],
    ['/contacts', { name: 'Sahyadri front desk' }],
    ['/companies', { name: 'Sahyadri Annex' }],
    ['/deals', { title: 'Sahyadri spot order', value: 5000 }],
  ]) {
    await request(app).post(`/api/v1${path}`).set('Authorization', `Bearer ${token}`).send(body)
  }
  await hit('GET /search', 200, { query: { q: 'Sahyadri' } })
  const notifications = await dataOf('GET /notifications', 200)
  await hit('PATCH /notifications/:id/read', 200, { path: `/notifications/${notifications[0]._id}/read` })
  await hit('PATCH /notifications/read-all', 200)

  // ---- the AI lead brief through the job queue, against a stand-in AI service: queued, polled (queued, done,
  // failed), cached, refreshed, and switched off
  const stub = await startAiStub()
  const saved = { ...env }
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'contract-test-ai-token-0123',
  })
  resetAiBriefState()
  const quiet = { info: () => {}, warn: () => {}, error: () => {} }
  // The win-probability score is stored by the worker on the lead, as a derived field: the lead then carries it.
  await enqueueScore(orgId, lead._id, { delayMs: 0 })
  await drainScores({ log: quiet })
  await hit('GET /leads/:id', 200, { path: `/leads/${lead._id}` })
  await hit('GET /leads', 200)
  await hit('PATCH /leads/:id', 200, { path: `/leads/${lead._id}`, body: { status: 'qualified' } })
  const briefOf = (id) => `/ai/leads/${id}/brief`
  const poll = (jobId) => hit('GET /ai/jobs/:jobId', 200, { path: `/ai/jobs/${jobId}` })
  await hit('POST /notes', 201, { body: { entityType: 'lead', entityId: lead._id, body: 'Asked for a quote.' } })
  const first = await dataOf('POST /ai/leads/:id/brief queued', 202, { path: briefOf(lead._id), body: {} })
  await poll(first.jobId)
  await drain({ log: quiet })
  await poll(first.jobId)
  await hit('POST /ai/leads/:id/brief', 200, { path: briefOf(lead._id), body: {} })
  const fresh = await dataOf('POST /ai/leads/:id/brief queued', 202, {
    path: briefOf(toConvert._id),
    body: { refresh: true },
  })
  await drain({ log: quiet })
  await poll(fresh.jobId)
  stub.state.reply = () => [502, { error: { code: 'BAD_OUTPUT', message: 'x' } }]
  const failed = await dataOf('POST /ai/leads/:id/brief queued', 202, {
    path: briefOf(lead._id),
    body: { refresh: true },
  })
  await drain({ log: quiet })
  await poll(failed.jobId)
  // ---- the chat: a streamed answer (its frames are contracts/chat-stream.json), a refusal, an AI error mid-stream,
  // then the saved thread, the list, a rating with a note, and its removal
  const chatSse = (res, cb) => {
    let data = ''
    res.on('data', (c) => (data += c))
    res.on('end', () => cb(null, data))
  }
  const chat = async (body, frames) => {
    stub.state.chatFrames = () => frames
    const res = await request(app)
      .post('/api/v1/ai/chat')
      .set('Authorization', `Bearer ${token}`)
      .buffer(true)
      .parse(chatSse)
      .send(body)
    expect(res.status).toBe(200)
    const got = [...res.body.matchAll(/event: (.+)\ndata: (.*)\n\n/g)].map(([, event, data]) => [
      event,
      JSON.parse(data),
    ])
    for (const [event, data] of got) streamSamples.set(event, [...(streamSamples.get(event) ?? []), data])
    return got
  }
  const answered = await chat({ message: 'What does Acme want?' }, [
    ['meta', { answered: true, promptVersion: 'rag/1', model: 'fake' }],
    ['token', { text: 'Acme wants a pilot [1].' }],
    ['citations', { citations: [{ n: 1, recordType: 'lead', recordId: String(lead._id), title: 'x', score: 0.9 }] }],
    ['done', { answered: true, text: 'Acme wants a pilot [1].', dropped: 0 }],
  ])
  await chat({ message: 'What is the weather?' }, [
    ['meta', { answered: false, promptVersion: 'rag/1' }],
    ['token', { text: "I don't know." }],
    ['done', { answered: false, text: "I don't know.", dropped: 0 }],
  ])
  await chat({ message: 'Break please' }, [
    ['token', { text: 'Starting' }],
    ['error', { code: 'X', message: 'x' }],
  ])
  // ---- the agent: tool steps and a proposed change in the stream, then confirm and reject
  env.agentEnabled = true
  const proposeMove = async (stage) => {
    stub.state.agentBodies = []
    const plan = [
      toolCalls([['search_records', { query: deal.title, types: ['deal'] }]]),
      toolCalls([['move_deal_stage', { ref: 1, stage }]], 2),
      answerStep('I have prepared that change [1].'),
    ]
    stub.state.agentReply = (_body, n) => plan[Math.min(n, plan.length) - 1]
    const frames = await chat({ message: `Move deal ${deal.title} to ${stage}` }, [])
    return frames.find(([event]) => event === 'proposal')[1].id
  }
  const toConfirm = await proposeMove('qualified')
  const toReject = await proposeMove('proposal')
  await hit('POST /ai/agent/actions/:id/confirm', 200, {
    path: `/ai/agent/actions/${toConfirm}/confirm`,
    method: 'POST',
  })
  await hit('POST /ai/agent/actions/:id/reject', 200, {
    path: `/ai/agent/actions/${toReject}/reject`,
    method: 'POST',
  })
  env.agentEnabled = false
  const threadId = answered[0][1].threadId
  await hit('GET /ai/chat/threads', 200, { query: { limit: 2 } })
  const thread = await dataOf('GET /ai/chat/threads/:id', 200, { path: `/ai/chat/threads/${threadId}` })
  const answer = thread.messages.find((m) => m.role === 'assistant')
  await hit('POST /ai/chat/messages/:id/feedback', 200, {
    path: `/ai/chat/messages/${answer._id}/feedback`,
    method: 'POST',
    body: { rating: 'down', note: 'Wrong deal' },
  })
  await hit('GET /ai/chat/threads/:id', 200, { path: `/ai/chat/threads/${threadId}` })
  await hit('DELETE /ai/chat/messages/:id/feedback', 200, { path: `/ai/chat/messages/${answer._id}/feedback` })
  await hit('DELETE /ai/chat/threads/:id', 200, { path: `/ai/chat/threads/${threadId}` })

  env.aiEnabled = false
  await hit('error', 503, { path: briefOf(lead._id), method: 'POST', body: {} })
  Object.assign(env, saved)
  await new Promise((resolve) => stub.server.close(resolve))

  // ---- the error envelope, one of each status the demo produces
  await hit('error', 404, { path: `/leads/${'0'.repeat(24)}` })
  const asMember = { as: memberToken, path: `/deals/${deal._id}`, body: { title: 'Mine now' } }
  await hit('error', 403, { ...asMember, method: 'PATCH' })
  await hit('error', 400, { path: '/leads', method: 'POST', body: {} })
  await hit('error', 401, { path: '/leads', as: '' })

  await hit('POST /auth/logout', 200, { as: '', withCookie: true })

  if (UPDATE) {
    const contract = Object.fromEntries(
      [...samples.keys()].sort().map((key) => {
        const shape = samples.get(key).map(shapeOf).reduce(mergeShapes)
        return [key, MAPS[key] ? asMap(shape, MAPS[key]) : shape]
      }),
    )
    writeFileSync(CONTRACT, `${JSON.stringify(contract, null, 2)}\n`)
    const stream = Object.fromEntries(
      [...streamSamples.keys()]
        .sort()
        .map((event) => [event, streamSamples.get(event).map(shapeOf).reduce(mergeShapes)]),
    )
    writeFileSync(STREAM_CONTRACT, `${JSON.stringify(stream, null, 2)}\n`)
  }
})

describe('the real API matches contracts/api-shapes.json', () => {
  const contract = JSON.parse(readFileSync(CONTRACT, 'utf8'))

  it('covers exactly the endpoints the contract lists', () => {
    expect([...samples.keys()].sort()).toEqual(Object.keys(contract).sort())
  })

  it.each(Object.keys(contract))('%s', (endpoint) => {
    for (const body of samples.get(endpoint) ?? []) expect(checkShape(contract[endpoint], body)).toEqual([])
  })
})

describe('the real chat stream matches contracts/chat-stream.json', () => {
  const contract = JSON.parse(readFileSync(STREAM_CONTRACT, 'utf8'))

  it('sends exactly the events the contract lists', () => {
    expect([...streamSamples.keys()].sort()).toEqual(Object.keys(contract).sort())
  })

  it.each(Object.keys(contract))('%s frame', (event) => {
    for (const data of streamSamples.get(event) ?? []) expect(checkShape(contract[event], data)).toEqual([])
  })
})
