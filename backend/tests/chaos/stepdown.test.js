// Chaos, in CI: the primary of a 3-node replica set steps down while lead creates are in flight. Every create writes the lead,
// its audit entry and its outbox event in ONE transaction, so whatever the answers were, the three must still be in step:
// no lead without its audit entry and event, none of them without the lead. A client that retries with its Idempotency-Key
// after a failed answer ends with exactly one lead per key. (docs/testing.md: CI.)
import { randomUUID } from 'node:crypto'

import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose from 'mongoose'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import app from '../../src/app.js'
import { Lead } from '../../src/models/CRM.js'
import { ActivityLog } from '../../src/models/Logs.js'
import OutboxEvent from '../../src/models/OutboxEvent.js'
import { bearer, seedOrg } from '../helpers.js'

let replSet
let ctx

const create = (name, key) =>
  request(app)
    .post('/api/v1/leads')
    .set(bearer(ctx.tokens.owner))
    .set(key ? { 'Idempotency-Key': key } : {})
    .send({ name })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Steps the current primary down (it closes its connections, so the command itself may fail). For 60 s it may not seek election
 * again: with 5 s, a slow election on a loaded runner let the old primary win it back and the test found "no new primary"
 * (CI run 51010046809, a failure of the test's own set-up, not of the product).
 */
async function stepDown() {
  try {
    await mongoose.connection.db.admin().command({ replSetStepDown: 60, secondaryCatchUpPeriodSecs: 0, force: true })
  } catch {
    // expected: the primary drops the connection that asked
  }
}

const primary = async () => (await mongoose.connection.db.admin().command({ hello: 1 })).primary

async function waitForPrimary() {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    try {
      const hello = await mongoose.connection.db.admin().command({ hello: 1 })
      if (hello.isWritablePrimary) return
    } catch {
      // still electing
    }
    await sleep(200)
  }
  throw new Error('no primary within 30 s')
}

/** The three counts that must agree, for the leads this test made. */
async function counts(prefix) {
  const re = new RegExp(`^${prefix}`)
  const leads = await Lead.find({ orgId: ctx.org._id, name: re }, { _id: 1 }).lean()
  const ids = leads.map((l) => l._id)
  return {
    leads: leads.length,
    audit: await ActivityLog.countDocuments({ orgId: ctx.org._id, entityType: 'lead', entityId: { $in: ids } }),
    events: await OutboxEvent.countDocuments({ orgId: ctx.org._id, type: 'lead.created', aggregateId: { $in: ids } }),
    ids,
  }
}

beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 3, storageEngine: 'wiredTiger' } })
  await mongoose.disconnect()
  await mongoose.connect(replSet.getUri(), { monitorCommands: true })
  ctx = await seedOrg('Stepdown')
  await Promise.all([Lead.syncIndexes(), ActivityLog.syncIndexes(), OutboxEvent.syncIndexes()])
}, 120_000)

afterAll(async () => {
  await mongoose.disconnect()
  await replSet?.stop()
  // The shared setup file disconnects again; a connection to nothing is fine.
})

describe('the primary steps down during writes', () => {
  it('every answer is a success or a clean error envelope, and lead, audit entry and outbox event stay in step', async () => {
    const results = []
    const failedCommands = []
    const client = mongoose.connection.getClient()
    const onFailed = (e) => failedCommands.push(e.failure?.codeName ?? e.failure?.message ?? 'failed')
    client.on('commandFailed', onFailed)
    const wave = async (from, n) => {
      const batch = await Promise.all(
        Array.from({ length: n }, (_, i) =>
          create(`step-a-${from + i}`).then(
            (res) => ({ status: res.status, body: res.body }),
            (err) => ({ status: 0, body: { error: String(err) } }),
          ),
        ),
      )
      results.push(...batch)
    }
    await wave(0, 10) // before
    const before = await primary()
    const stepping = stepDown()
    await wave(10, 60) // during: the election takes a second or two
    await stepping
    await waitForPrimary()
    // Under load the first step-down can be refused or lose the race; ask again (a few times) until the primary has changed.
    for (let attempt = 0; attempt < 3 && (await primary()) === before; attempt++) {
      await stepDown()
      await waitForPrimary()
    }
    expect(await primary(), 'a new primary was elected: the step-down really happened').not.toBe(before)
    await wave(70, 10) // after
    client.off('commandFailed', onFailed)
    // The step-down really disturbed commands that were in flight (the driver then retried them): otherwise this proves nothing.
    expect(failedCommands.length, 'commands failed during the election').toBeGreaterThan(0)

    expect(results).toHaveLength(80)
    for (const r of results) {
      expect(r.status, JSON.stringify(r.body)).not.toBe(0) // never a hang or a dropped socket
      if (r.status !== 201) {
        // a clean error: the envelope, a 5xx class, never a stack trace
        expect(r.status).toBeGreaterThanOrEqual(500)
        expect(r.body).toMatchObject({ success: false, data: null, error: { code: expect.any(String) } })
      }
    }
    const created = results.filter((r) => r.status === 201).length
    const c = await counts('step-a-')
    // A failed answer may still have committed (the commit's outcome was unknown to the client), so the leads can
    // outnumber the 201s; what must hold is that nothing is half-written.
    expect(c.leads).toBeGreaterThanOrEqual(created)
    expect(c.audit).toBe(c.leads)
    expect(c.events).toBe(c.leads)
    expect(created).toBeGreaterThan(0)
  }, 120_000)

  it('a retry with the same Idempotency-Key after a failed answer leaves exactly one lead per key', async () => {
    await waitForPrimary()
    const keys = Array.from({ length: 24 }, (_, i) => ({ key: randomUUID(), name: `step-b-${i}` }))
    const attempt = ({ key, name }) =>
      create(name, key).then(
        (res) => res.status,
        () => 0,
      )
    const stepping = (async () => {
      await sleep(150)
      await stepDown()
    })()
    const first = await Promise.all(keys.map(attempt))
    await stepping
    await waitForPrimary()
    // The client's rule: a 5xx or no answer is retried with the SAME key until it gets a settled answer.
    for (let round = 0; round < 5; round++) {
      const pending = keys.filter((_, i) => first[i] === 0 || first[i] >= 500)
      if (pending.length === 0) break
      const again = await Promise.all(pending.map(attempt))
      pending.forEach((p, i) => {
        first[keys.indexOf(p)] = again[i]
      })
      await sleep(300)
    }
    expect(first.every((s) => s === 201 || s === 409)).toBe(true) // 409: still in progress or replayed conflict
    // Settle any 409 (in progress) by asking until a final answer.
    for (let i = 0; i < 20 && first.some((s) => s === 409); i++) {
      await sleep(500)
      const left = keys.filter((_, j) => first[j] === 409)
      const again = await Promise.all(left.map(attempt))
      left.forEach((k, j) => {
        first[keys.indexOf(k)] = again[j]
      })
    }
    const c = await counts('step-b-')
    expect(c.leads).toBe(keys.length) // one per key: not lost, not doubled
    expect(c.audit).toBe(c.leads)
    expect(c.events).toBe(c.leads)
  }, 180_000)
})
