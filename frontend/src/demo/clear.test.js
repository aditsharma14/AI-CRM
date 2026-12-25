// The demo answers a blank as the API does (D16, D19; backend/tests/clear-fields.test.js): a create takes it as "not given",
// an update clears an optional field and refuses a required one or the owner, and an event cannot end before it starts.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

beforeEach(async () => {
  server.use(...createDemoApi().handlers)
  const login = await api.post('/auth/login', { email: DEMO_ACCOUNTS.manager.email, password: 'x' })
  setAccessToken(login.data.data.accessToken)
})

const refusal = (call) =>
  call().then(
    () => null,
    (error) => error.response.status,
  )

describe('a blank in the demo', () => {
  it('create: is "not given"', async () => {
    const lead = (await api.post('/leads', { name: 'Blank', phone: '', email: '', source: '' })).data.data
    expect(lead).not.toHaveProperty('phone')
    expect(lead).not.toHaveProperty('email')
  })

  it.each([
    ['leads', { name: 'Clear me', phone: '555 0100 99', source: 'Web' }, ['phone', 'source']],
    ['contacts', { name: 'Clear me', phone: '555 0100 99', title: 'VP' }, ['phone', 'title']],
    ['companies', { name: 'Clear me', domain: 'acme.test', industry: 'Retail' }, ['domain', 'industry']],
  ])('update %s: a blank clears an optional field, and nothing else changes', async (path, body, fields) => {
    const { _id } = (await api.post(`/${path}`, body)).data.data
    const cleared = (await api.patch(`/${path}/${_id}`, Object.fromEntries(fields.map((f) => [f, ''])))).data.data
    for (const f of fields) expect(cleared).not.toHaveProperty(f)
    expect(cleared.name).toBe('Clear me')
    const again = (await api.get(`/${path}`, { params: { q: 'Clear me' } })).data.data.find((r) => r._id === _id)
    for (const f of fields) expect(again).not.toHaveProperty(f)
  })

  it('update: null clears too, and a required field or the owner refuses a blank', async () => {
    const { _id } = (await api.post('/leads', { name: 'Keep', phone: '555 0100 99' })).data.data
    const cleared = (await api.patch(`/leads/${_id}`, { phone: null })).data.data
    expect(cleared).not.toHaveProperty('phone')
    expect(await refusal(() => api.patch(`/leads/${_id}`, { name: '' }))).toBe(400)
    expect(await refusal(() => api.patch(`/leads/${_id}`, { ownerId: '' }))).toBe(400)
    expect(await refusal(() => api.patch(`/leads/${_id}`, { ownerId: null }))).toBe(400)
  })

  it('update: a field with a default goes back to it (a deal probability is 50 again)', async () => {
    const { _id } = (await api.post('/deals', { title: 'P', value: 1, probability: 10 })).data.data
    const cleared = (await api.patch(`/deals/${_id}`, { probability: '' })).data.data
    expect(cleared.probability).toBe(50)
  })

  it('an event may not end before it starts; a one-sided edit is checked against the stored one', async () => {
    const body = { type: 'event', title: 'Call', startAt: '2026-11-02T10:00:00Z' }
    expect(await refusal(() => api.post('/activities', { ...body, endAt: '2026-11-02T09:00:00Z' }))).toBe(400)
    const { _id } = (await api.post('/activities', { ...body, endAt: '2026-11-02T10:00:00Z' })).data.data
    expect(await refusal(() => api.patch(`/activities/${_id}`, { endAt: '2026-11-02T09:00:00Z' }))).toBe(400)
    expect(await refusal(() => api.patch(`/activities/${_id}`, { startAt: '2026-11-02T11:00:00Z' }))).toBe(400)
    const ok = (await api.patch(`/activities/${_id}`, { endAt: '' })).data.data
    expect(ok).not.toHaveProperty('endAt')
  })
})
