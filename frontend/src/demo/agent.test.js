// The demo's agent mirrors the API's rules for a proposed change (backend/tests/agent.test.js): a move is a card until
// it is confirmed; only the proposer answers it; once is enough (409); late is 410; a deal that is not yours is refused.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { streamChat } from '../api/chatStream.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

let demo
let time
const signIn = async (account) => {
  setAccessToken((await api.post('/auth/login', { email: account.email, password: 'x' })).data.data.accessToken)
}
const frames = async (message) => {
  const out = []
  for await (const f of streamChat({ message })) out.push(f)
  return out
}
beforeEach(async () => {
  time = new Date('2026-11-02T06:30:00.000Z')
  demo = createDemoApi({ now: () => time, chatDelayMs: 0 })
  server.use(...demo.handlers)
  await signIn(DEMO_ACCOUNTS.manager)
})
const mine = () => demo.db().deals.find((d) => d.ownerId === demo.db().users.find((u) => u.role === 'manager')._id)
const proposeMove = async (stage = 'Qualified') => {
  const deal = mine()
  const got = await frames(`Move deal ${deal.title} to ${stage}`)
  return { deal, got, id: got.find((f) => f.event === 'proposal')?.data.id }
}
const post = (path) => api.post(path).catch((err) => err.response)

describe('the demo agent', () => {
  it('a move is a pending card and changes nothing until it is confirmed', async () => {
    const { deal, got, id } = await proposeMove()
    const before = deal.stageKey
    expect(got.map((f) => f.event)).toContain('step')
    expect(got.find((f) => f.event === 'proposal').data).toMatchObject({ state: 'pending' })
    expect(demo.db().deals.find((d) => d._id === deal._id).stageKey).toBe(before)
    const res = await post(`/ai/agent/actions/${id}/confirm`)
    expect(res.data.data.state).toBe('done')
    expect(demo.db().deals.find((d) => d._id === deal._id).stageKey).toBe('qualified')
  })

  it('a second confirm is 409 ACTION_NOT_PENDING; a reject closes the card; late is 410', async () => {
    const first = await proposeMove()
    await post(`/ai/agent/actions/${first.id}/confirm`)
    const again = await post(`/ai/agent/actions/${first.id}/confirm`)
    expect([again.status, again.data.error.code]).toEqual([409, 'ACTION_NOT_PENDING'])

    const second = await proposeMove('Proposal')
    expect((await post(`/ai/agent/actions/${second.id}/reject`)).data.data.state).toBe('rejected')
    expect((await post(`/ai/agent/actions/${second.id}/confirm`)).status).toBe(409)

    const third = await proposeMove('Won')
    time = new Date(time.getTime() + 16 * 60_000)
    const late = await post(`/ai/agent/actions/${third.id}/confirm`)
    expect([late.status, late.data.error.code]).toEqual([410, 'ACTION_EXPIRED'])
  })

  it("only the proposer: another user gets 404, and a deal that is not the member's is refused up front", async () => {
    const { id, deal } = await proposeMove()
    await signIn(DEMO_ACCOUNTS.member)
    expect((await post(`/ai/agent/actions/${id}/confirm`)).status).toBe(404)
    const got = await frames(`Move deal ${deal.title} to Qualified`)
    expect(got.some((f) => f.event === 'proposal')).toBe(false)
    expect(got.find((f) => f.event === 'step' && f.data.status === 'error')?.data.message).toMatch(/you own/)
  })
})
