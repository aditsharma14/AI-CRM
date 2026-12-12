// The demo's half of the contract (../../../contracts/shape.js): every endpoint in contracts/api-shapes.json is called
// on the demo's handlers through the app's own axios client, and each response must match the real API's shape.
// backend/tests/api-contract.test.js checks the real API against the same file, so neither side can drift alone.
import { beforeAll, describe, expect, it } from 'vitest'

import contract from '../../../contracts/api-shapes.json'
import streamContract from '../../../contracts/chat-stream.json'
import { checkShape } from '../../../contracts/shape.js'
import { API, server } from '../../tests/server.js'
import { streamChat } from '../api/chatStream.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS, KIND, oid } from './seed.js'

/** endpoint -> response bodies */
const samples = new Map()
const record = (endpoint, body) => samples.set(endpoint, [...(samples.get(endpoint) ?? []), body])

/** chat event name -> the data objects the demo's stream sent (checked against contracts/chat-stream.json) */
const streamSamples = new Map()

/** Calls through the real client; errors are recorded too (their bodies are envelopes as well). */
async function call(endpoint, { path, body, params, headers, expect: status = 200 } = {}) {
  const [method, template] = endpoint.split(' ')
  const res = await api
    .request({ method, url: path ?? template, data: body, params, headers })
    .catch((err) => err.response ?? Promise.reject(err))
  expect(res.status, `${endpoint} -> ${JSON.stringify(res.data)}`).toBe(status)
  record(endpoint, res.data)
  return res.data.data
}
const errorSample = async (request, status) => {
  const res = await request().catch((err) => err.response)
  expect(res.status).toBe(status)
  record('error', res.data)
  return res.data
}

const id = (kind, n) => oid(KIND[kind], n)

beforeAll(async () => {
  const demo = createDemoApi({ now: () => new Date('2026-11-02T06:30:00.000Z'), chatDelayMs: 0 })
  // Kept across this file's tests: the global afterEach resets handlers, so re-add them before each call below.
  const use = () => server.use(...demo.handlers)
  use()

  const member = await call('POST /auth/login', { body: { email: DEMO_ACCOUNTS.member.email, password: 'x' } })
  const manager = await call('POST /auth/login', { body: { email: DEMO_ACCOUNTS.manager.email, password: 'x' } })
  setAccessToken(manager.accessToken)
  setAccessToken((await call('POST /auth/refresh')).accessToken)

  for (const endpoint of ['GET /org', 'GET /org/members', 'GET /org/teams', 'GET /org/pipeline-stages']) {
    await call(endpoint)
  }
  await call('GET /org/email-templates')
  await call('GET /config')

  // companies, contacts, leads: full and minimal records, as the backend test samples them
  const company = await call('POST /companies', {
    body: { name: 'Bhima Packaging', domain: 'bhima.example', industry: 'Packaging', size: '11-50' },
    expect: 201,
  })
  const bareCompany = await call('POST /companies', { body: { name: 'Bare Co' }, expect: 201 })
  await call('GET /companies')
  await call('GET /companies/:id', { path: `/companies/${company._id}` })
  await call('GET /companies/:id', { path: `/companies/${bareCompany._id}` })
  await call('PATCH /companies/:id', { path: `/companies/${id('company', 1)}`, body: { industry: 'Wholesale' } })
  await call('DELETE /companies/:id', { path: `/companies/${bareCompany._id}` })

  const contact = await call('POST /contacts', {
    body: {
      name: 'Leela Rao',
      email: 'leela@bhima.example',
      phone: '+91 98220 00001',
      title: 'Owner',
      companyId: company._id,
      tags: ['new'],
    },
    expect: 201,
  })
  const bareContact = await call('POST /contacts', { body: { name: 'Walk-in' }, expect: 201 })
  await call('GET /contacts')
  await call('GET /contacts/:id', { path: `/contacts/${contact._id}` })
  await call('GET /contacts/:id', { path: `/contacts/${bareContact._id}` })
  await call('PATCH /contacts/:id', { path: `/contacts/${id('contact', 1)}`, body: { title: 'Director' } })
  await call('DELETE /contacts/:id', { path: `/contacts/${bareContact._id}` })

  const lead = await call('POST /leads', {
    body: {
      name: 'Omkar Jadhav',
      email: 'omkar@example.in',
      phone: '+91 98220 00002',
      source: 'Website',
      status: 'qualified',
      companyId: company._id,
    },
    expect: 201,
  })
  const bareLead = await call('POST /leads', { body: { name: 'Bare lead' }, expect: 201 })
  await call('POST /leads/:id/convert', {
    path: `/leads/${lead._id}/convert`,
    body: { title: 'Omkar deal', value: 90000 },
    expect: 201,
  })
  await call('GET /leads')
  await call('GET /leads', { params: { limit: 1 } }) // a page with a nextCursor, as the backend samples it
  await call('GET /leads/:id', { path: `/leads/${id('lead', 6)}` })
  await call('GET /leads/:id', { path: `/leads/${bareLead._id}` })
  await call('PATCH /leads/:id', { path: `/leads/${id('lead', 6)}`, body: { status: 'qualified' } })
  await call('DELETE /leads/:id', { path: `/leads/${bareLead._id}` })

  // deals, with a close
  await call('POST /deals', {
    body: {
      title: 'Bhima cartons',
      value: 120000,
      probability: 60,
      stageKey: 'proposal',
      companyId: company._id,
      contactIds: [contact._id],
    },
    expect: 201,
  })
  const bareDeal = await call('POST /deals', { body: { title: 'Bare deal', value: 0 }, expect: 201 })
  await call('PATCH /deals/:id/move-stage', {
    path: `/deals/${id('deal', 9)}/move-stage`,
    body: { stageKey: 'won', wonLostReason: 'Next-day delivery' },
  })
  await call('PATCH /deals/:id/move-stage', { path: `/deals/${bareDeal._id}/move-stage`, body: { stageKey: 'new' } })
  await call('GET /deals')
  await call('GET /deals', { params: { limit: 1 } })
  await call('GET /deals/board')
  await call('GET /deals/board', { params: { ownerId: manager.user.id } })
  await call('GET /deals/:id', { path: `/deals/${id('deal', 11)}` })
  await call('GET /deals/:id', { path: `/deals/${bareDeal._id}` })
  await call('PATCH /deals/:id', { path: `/deals/${id('deal', 11)}`, body: { probability: 100 } })
  await call('DELETE /deals/:id', { path: `/deals/${bareDeal._id}` })

  // activities, notes
  await call('POST /activities', {
    body: {
      type: 'task',
      title: 'Send samples',
      description: 'Two sizes',
      priority: 'high',
      dueDate: '2026-11-05T10:00:00.000Z',
      linkedTo: { entityType: 'deal', entityId: id('deal', 9) },
    },
    expect: 201,
  })
  await call('POST /activities', {
    body: {
      type: 'meeting',
      title: 'Visit',
      startAt: '2026-11-06T05:30:00.000Z',
      endAt: '2026-11-06T06:30:00.000Z',
      allDay: false,
    },
    expect: 201,
  })
  const bareTask = await call('POST /activities', { body: { type: 'call', title: 'Call back' }, expect: 201 })
  await call('GET /activities')
  await call('GET /activities/:id', { path: `/activities/${id('activity', 1)}` })
  await call('GET /activities/:id', { path: `/activities/${bareTask._id}` })
  await call('PATCH /activities/:id', { path: `/activities/${id('activity', 1)}`, body: { priority: 'medium' } })
  await call('PATCH /activities/:id/toggle-status', { path: `/activities/${id('activity', 1)}/toggle-status` })
  await call('DELETE /activities/:id', { path: `/activities/${bareTask._id}` })

  await call('POST /notes', { body: { entityType: 'deal', entityId: id('deal', 9), body: 'Confirmed.' }, expect: 201 })
  const extra = await call('POST /notes', {
    body: { entityType: 'deal', entityId: id('deal', 9), body: 'Second' },
    expect: 201,
  })
  await call('GET /notes', { params: { entityType: 'deal', entityId: id('deal', 9) } })
  await call('PATCH /notes/:id', { path: `/notes/${id('note', 1)}`, body: { body: 'Volume confirmed.' } })
  await call('DELETE /notes/:id', { path: `/notes/${extra._id}` })

  // the AI lead brief: queued and polled, then cached, then regenerated (a lead with history, so citations are sampled)
  const briefPath = `/ai/leads/${id('lead', 1)}/brief`
  const first = await call('POST /ai/leads/:id/brief queued', { path: briefPath, body: {}, expect: 202 })
  await call('GET /ai/jobs/:jobId', { path: `/ai/jobs/${first.jobId}` })
  await call('POST /ai/leads/:id/brief', { path: briefPath, body: {} })
  const fresh = await call('POST /ai/leads/:id/brief queued', { path: briefPath, body: { refresh: true }, expect: 202 })
  await call('GET /ai/jobs/:jobId', { path: `/ai/jobs/${fresh.jobId}` })
  // the chat: a streamed answer citing seed records, a refusal, the saved threads, a rating and its removal
  const ask = async (message) => {
    const got = []
    for await (const { event, data } of streamChat({ message })) {
      got.push([event, data])
      streamSamples.set(event, [...(streamSamples.get(event) ?? []), data])
    }
    return got
  }
  const answered = await ask('What is the status of Sahyadri?')
  await ask('What is the weather forecast tomorrow?')
  await ask('Anything on Sahyadri again?') // a third thread, so the page of two has a cursor
  // the agent: a scripted move becomes a confirm card; one is confirmed, one rejected (the manager owns the demo deals)
  const dealTitle = demo.db().deals.find((d) => d.ownerId === manager.user.id)?.title
  const moveTo = async (stage) =>
    (await ask(`Move deal ${dealTitle} to ${stage}`)).find(([event]) => event === 'proposal')[1].id
  const toConfirm = await moveTo('Qualified')
  const toReject = await moveTo('Proposal')
  await call('POST /ai/agent/actions/:id/confirm', { path: `/ai/agent/actions/${toConfirm}/confirm` })
  await call('POST /ai/agent/actions/:id/reject', { path: `/ai/agent/actions/${toReject}/reject` })
  const chatThreadId = answered[0][1].threadId
  await call('GET /ai/chat/threads', { params: { limit: 2 } })
  const chatThread = await call('GET /ai/chat/threads/:id', { path: `/ai/chat/threads/${chatThreadId}` })
  const chatAnswer = chatThread.messages.find((m) => m.role === 'assistant')
  await call('POST /ai/chat/messages/:id/feedback', {
    path: `/ai/chat/messages/${chatAnswer._id}/feedback`,
    body: { rating: 'down', note: 'Wrong deal' },
  })
  await call('GET /ai/chat/threads/:id', { path: `/ai/chat/threads/${chatThreadId}` })
  await call('DELETE /ai/chat/messages/:id/feedback', { path: `/ai/chat/messages/${chatAnswer._id}/feedback` })
  await call('DELETE /ai/chat/threads/:id', { path: `/ai/chat/threads/${chatThreadId}` })

  await call('GET /dashboard/overview')
  await call('GET /dashboard/reports')
  await call('GET /search', { params: { q: 'Sahyadri' } })
  const notifications = await call('GET /notifications')
  await call('PATCH /notifications/:id/read', { path: `/notifications/${notifications[0]._id}/read` })
  await call('PATCH /notifications/read-all')

  // integrations and CSV import: webhooks need integrations:manage, which the demo's two accounts lack, so the
  // test adds an owner to the demo's own database and signs in as it
  const [managerRow] = demo.db().users.filter((u) => u.email === DEMO_ACCOUNTS.manager.email)
  demo.db().users.push({ ...managerRow, _id: id('user', 90), email: 'owner@demo.example', role: 'owner' })
  const owner = await call('POST /auth/login', { body: { email: 'owner@demo.example', password: 'x' } })
  setAccessToken(owner.accessToken)
  const hook = await call('POST /integrations/webhooks', {
    body: { url: 'https://93.184.216.34/hooks/nimbus', events: ['lead.created'], description: 'Contract' },
    expect: 201,
  })
  await call('GET /integrations/webhooks')
  await call('PATCH /integrations/webhooks/:id', {
    path: `/integrations/webhooks/${hook._id}`,
    body: { enabled: false },
  })
  await call('POST /integrations/webhooks/:id/rotate-secret', {
    path: `/integrations/webhooks/${hook._id}/rotate-secret`,
    body: { overlapHours: 1 },
  })
  const deliveries = await call('GET /integrations/webhooks/:id/deliveries', {
    path: `/integrations/webhooks/${hook._id}/deliveries`,
  })
  const dead = deliveries.find((d) => d.state === 'dead')
  await call('POST /integrations/webhooks/:id/deliveries/:deliveryId/redeliver', {
    path: `/integrations/webhooks/${hook._id}/deliveries/${dead._id}/redeliver`,
  })
  await call('DELETE /integrations/webhooks/:id', { path: `/integrations/webhooks/${hook._id}` })

  const upload = await call('POST /imports', {
    path: '/imports?resource=lead&filename=leads.csv',
    body: 'Name,Email\nAda Lovelace,ada@contract.test\n,missing@contract.test',
    headers: { 'Content-Type': 'text/csv' },
    expect: 201,
  })
  await call('POST /imports/:id/preview', {
    path: `/imports/${upload._id}/preview`,
    body: { mapping: { name: 'Name', email: 'Email' } },
  })
  await call('POST /imports/:id/apply', {
    path: `/imports/${upload._id}/apply`,
    body: { mapping: { name: 'Name', email: 'Email' }, dryRun: true },
  })
  await call('POST /imports/:id/apply', {
    path: `/imports/${upload._id}/apply`,
    body: { mapping: { name: 'Name', email: 'Email' } },
    expect: 202,
  })
  await call('GET /imports/:id', { path: `/imports/${upload._id}` })
  setAccessToken(manager.accessToken)

  // the error envelope: 404, 403 (the member changing the manager's deal), 400, 401, and the demo's own 400
  await errorSample(() => api.get(`/leads/${'0'.repeat(24)}`), 404)
  setAccessToken(member.accessToken)
  await errorSample(() => api.patch(`/deals/${id('deal', 6)}`, { title: 'Mine now' }), 403)
  setAccessToken(manager.accessToken)
  await errorSample(() => api.post('/leads', {}), 400)
  record('error', await (await fetch(`${API}/leads`)).json())
  const notAvailable = await errorSample(
    () => api.post('/org/members/invite', { email: 'x@y.example', role: 'member' }),
    400,
  )
  expect(notAvailable.error.code).toBe('NOT_AVAILABLE_IN_DEMO')

  await call('POST /auth/logout')
}, 30_000)

describe('the demo matches contracts/api-shapes.json', () => {
  it('answers every endpoint in the contract, and only those', () => {
    expect([...samples.keys()].sort()).toEqual(Object.keys(contract).sort())
  })

  it.each(Object.keys(contract))('%s', (endpoint) => {
    for (const body of samples.get(endpoint) ?? []) expect(checkShape(contract[endpoint], body)).toEqual([])
  })
})

describe('the demo chat stream matches contracts/chat-stream.json', () => {
  // The demo has no failing AI, so it never sends an `error` frame; the real stream's is pinned by the backend test.
  it('sends every event the contract lists except error', () => {
    expect([...streamSamples.keys()].sort()).toEqual(
      Object.keys(streamContract)
        .filter((e) => e !== 'error')
        .sort(),
    )
  })

  it.each(Object.keys(streamContract).filter((e) => e !== 'error'))('%s frame', (event) => {
    for (const data of streamSamples.get(event) ?? []) expect(checkShape(streamContract[event], data)).toEqual([])
  })
})
