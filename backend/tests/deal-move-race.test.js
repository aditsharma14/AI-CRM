// move-stage is one conditional update: a lost race is 409 CONFLICT and writes nothing, a deal is logged and its
// "won" notification sent once, a move to the stage it is already in is a no-op, and a reopen clears the close.
import { randomUUID } from 'node:crypto'

import request from 'supertest'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog, Notification } from '../src/models/Logs.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1/deals'
let ctx

beforeAll(async () => {
  ctx = await seedOrg('Move race')
})
afterEach(() => vi.restoreAllMocks())

const move = (id, body, { role = 'owner', key } = {}) => {
  const req = request(app).patch(`${api}/${id}/move-stage`).set(bearer(ctx.tokens[role]))
  if (key) req.set('Idempotency-Key', key)
  return req.send(typeof body === 'string' ? { stageKey: body } : body)
}
const newDeal = (owner = ctx.users.owner) => makeRecord('deals', ctx.org, owner)
const moves = (id) => ActivityLog.countDocuments({ entityId: id, action: 'move-stage' })
const notices = (id) => Notification.countDocuments({ entityId: id })

/** Another request moves the deal to `toStage` after this one has read it: the race, made deterministic. */
function someoneElseMoves(dealId, toStage) {
  const realFindOne = Deal.findOne.bind(Deal)
  vi.spyOn(Deal, 'findOne').mockImplementationOnce((...args) => {
    const query = realFindOne(...args)
    return {
      then: (ok, fail) =>
        query
          .then(async (doc) => {
            await Deal.updateOne({ _id: dealId }, { stageKey: toStage })
            return doc
          })
          .then(ok, fail),
    }
  })
}

describe('two moves at once', () => {
  it.each([1, 2, 3, 4, 5])('leave one audit entry and one won notification (round %i)', async () => {
    const deal = await newDeal()
    const results = await Promise.all([move(deal._id, 'won'), move(deal._id, 'won')])

    expect(results.map((r) => r.status).sort()).toSatisfy(
      (s) => s.every((x) => x === 200 || x === 409) && s.includes(200),
    )
    expect(await moves(deal._id)).toBe(1)
    expect(await notices(deal._id)).toBe(1)
    expect((await Deal.findById(deal._id)).status).toBe('won')
  })
})

describe('a move of a stage that is stale', () => {
  it('is 409 CONFLICT in the envelope, and logs and notifies nothing', async () => {
    const deal = await newDeal()
    someoneElseMoves(deal._id, 'qualified')
    const res = await move(deal._id, 'won')

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ success: false, data: null, error: { code: 'CONFLICT' }, meta: null })
    const stored = await Deal.findById(deal._id)
    expect(stored.stageKey).toBe('qualified')
    expect(stored.status).toBe('open')
    expect(await moves(deal._id)).toBe(0)
    expect(await notices(deal._id)).toBe(0)
  })

  it("is still 403 for a member's move of someone else's deal, and 404 across orgs", async () => {
    const deal = await newDeal(ctx.users.manager)
    someoneElseMoves(deal._id, 'qualified')
    expect((await move(deal._id, 'won', { role: 'member' })).status).toBe(403)

    const foreign = await seedOrg('Foreign')
    const theirs = await makeRecord('deals', foreign.org, foreign.users.owner)
    expect((await move(theirs._id, 'won')).status).toBe(404)
  })
})

describe('Idempotency-Key and a lost race', () => {
  it('a 409 is final, so its key replays the same 409; a new key after a refetch can succeed', async () => {
    const deal = await newDeal()
    const key = randomUUID()
    someoneElseMoves(deal._id, 'qualified')
    const lost = await move(deal._id, 'won', { key })
    expect(lost.status).toBe(409)

    const replay = await move(deal._id, 'won', { key })
    expect(replay.status).toBe(409)
    expect(replay.headers['idempotent-replayed']).toBe('true')
    expect(replay.body).toEqual(lost.body)
    expect(await moves(deal._id)).toBe(0)

    const retry = await move(deal._id, 'won', { key: randomUUID() })
    expect(retry.status).toBe(200)
    expect(retry.body.data.status).toBe('won')
    expect(await moves(deal._id)).toBe(1)
  })
})

describe('a move to the stage the deal is already in', () => {
  it('is a 200 no-op: no audit entry, no notification', async () => {
    const deal = await newDeal()
    expect((await move(deal._id, 'qualified')).status).toBe(200)
    const before = await moves(deal._id)

    const res = await move(deal._id, 'qualified')
    expect(res.status).toBe(200)
    expect(res.body.data.stageKey).toBe('qualified')
    expect(await moves(deal._id)).toBe(before)
    expect(await notices(deal._id)).toBe(0)
  })

  it('does not close a closed deal again: one notification, closedAt kept', async () => {
    const deal = await newDeal()
    const first = await move(deal._id, { stageKey: 'won', wonLostReason: 'Price' })
    const again = await move(deal._id, { stageKey: 'won', wonLostReason: 'Other' })

    expect(again.status).toBe(200)
    expect(again.body.data.closedAt).toBe(first.body.data.closedAt)
    expect(again.body.data.wonLostReason).toBe('Price')
    expect(await moves(deal._id)).toBe(1)
    expect(await notices(deal._id)).toBe(1)
  })
})

describe('reopening', () => {
  it('open -> won -> open clears closedAt and wonLostReason and sets status open', async () => {
    const deal = await newDeal()
    const won = await move(deal._id, { stageKey: 'won', wonLostReason: 'Price' })
    expect(won.body.data).toMatchObject({ status: 'won', wonLostReason: 'Price' })
    expect(won.body.data.closedAt).toBeDefined()

    const reopened = await move(deal._id, 'proposal')
    expect(reopened.body.data).toMatchObject({ stageKey: 'proposal', status: 'open' })
    expect(reopened.body.data).not.toHaveProperty('closedAt')
    expect(reopened.body.data).not.toHaveProperty('wonLostReason')
    const stored = await Deal.findById(deal._id).lean()
    expect(stored).not.toHaveProperty('closedAt')
    expect(stored).not.toHaveProperty('wonLostReason')
    expect(await moves(deal._id)).toBe(2)
  })

  it('won -> lost without a reason does not keep the won reason', async () => {
    const deal = await newDeal()
    await move(deal._id, { stageKey: 'won', wonLostReason: 'Price' })
    const lost = await move(deal._id, 'lost')
    expect(lost.body.data.status).toBe('lost')
    expect(lost.body.data).not.toHaveProperty('wonLostReason')
  })
})
