// Property test (fast-check): whatever the number of parallel requests carrying one Idempotency-Key, the handler runs
// exactly once, and every request gets either that one answer (run or replay) or a 409 IDEMPOTENCY_IN_PROGRESS to retry.
import { randomUUID } from 'node:crypto'

import express from 'express'
import fc from 'fast-check'
import mongoose from 'mongoose'
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import { errorHandler } from '../../src/middleware/errorHandler.js'
import { idempotent } from '../../src/middleware/idempotency.js'
import IdempotencyRecord from '../../src/models/IdempotencyRecord.js'
import { apiResponse, asyncHandler } from '../../src/utils/http.js'

const userId = String(new mongoose.Types.ObjectId())
const orgId = String(new mongoose.Types.ObjectId())

/** A one-route app whose handler counts its runs (and is slow enough for the others to arrive meanwhile). */
function counting() {
  const state = { runs: 0 }
  const app = express()
  app.use(express.json())
  app.use((req, _res, next) => {
    req.user = { id: userId, orgId, role: 'owner' }
    req.log = { error: () => {} }
    next()
  })
  app.post(
    '/thing',
    idempotent(),
    asyncHandler(async (_req, res) => {
      state.runs += 1
      await new Promise((resolve) => setTimeout(resolve, 30))
      apiResponse(res, { run: state.runs }, null, 201)
    }),
  )
  app.use(errorHandler)
  return { app, state }
}

describe('idempotency under parallel requests', () => {
  // The claim is one insert under a unique index: without the index built, two parallel requests both win it (a CI run on a
  // cold database ran the handler twice). tests/idempotency.test.js waits for the index in the same way.
  beforeAll(() => IdempotencyRecord.syncIndexes())

  it('runs the handler once and answers every request with that answer or a retryable 409', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2, max: 8 }), fc.json(), async (parallel, extra) => {
        const { app, state } = counting()
        const key = randomUUID()
        const body = { extra: JSON.parse(extra) }
        const sent = await Promise.all(
          Array.from({ length: parallel }, () => request(app).post('/thing').set('Idempotency-Key', key).send(body)),
        )
        expect(state.runs).toBe(1)
        for (const res of sent) {
          if (res.status === 409) expect(res.body.error.code).toBe('IDEMPOTENCY_IN_PROGRESS')
          else expect([res.status, res.body.data]).toEqual([201, { run: 1 }])
        }
        expect(sent.some((res) => res.status === 201)).toBe(true)
        // A retry after the dust settles replays the stored answer without running again.
        const retry = await request(app).post('/thing').set('Idempotency-Key', key).send(body)
        expect([retry.status, retry.headers['idempotent-replayed'], state.runs]).toEqual([201, 'true', 1])
      }),
      { numRuns: 12 },
    )
  }, 60_000)
})
