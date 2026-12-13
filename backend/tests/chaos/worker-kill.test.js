// Chaos, in CI: a REAL worker process is SIGKILLed while it holds a job's lease, and a second real worker process takes the
// job over once the lease runs out. The job runs to the end exactly once more: one brief, one AI call that answered, attempts 2,
// and no third run later (the dead worker's lease cannot fire again). (docs/testing.md: CI.)
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import app from '../../src/app.js'
import { env } from '../../src/config/index.js'
import AiBrief from '../../src/models/AiBrief.js'
import AiJob from '../../src/models/AiJob.js'
import { Lead } from '../../src/models/CRM.js'
import Note from '../../src/models/Note.js'
import { startAiStub } from '../aiStub.js'
import { bearer, seedOrg } from '../helpers.js'
import { spawnWorker, waitFor } from '../workerProcess.js'

let ctx
let stub
const stubUrl = () => `http://127.0.0.1:${stub.server.address().port}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

beforeAll(async () => {
  ctx = await seedOrg('Worker kill')
  stub = await startAiStub()
  await AiJob.syncIndexes()
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: stubUrl(),
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
})
afterAll(() => new Promise((resolve) => stub.server.close(resolve)))

describe('a worker killed while it holds a lease', () => {
  it('SIGKILL mid-lease: a second worker finishes the job, once, and nobody runs it a third time', async () => {
    const lead = await Lead.create({
      orgId: ctx.org._id,
      name: 'Kill Test',
      status: 'qualified',
      ownerId: ctx.users.owner._id,
    })
    await Note.create({
      orgId: ctx.org._id,
      entityType: 'lead',
      entityId: lead._id,
      body: 'Budget approved for forty label printers',
      authorId: ctx.users.owner._id,
    })
    const res = await request(app).post(`/api/v1/ai/leads/${lead._id}/brief`).set(bearer(ctx.tokens.owner)).send({})
    expect(res.status, JSON.stringify(res.body)).toBe(202)
    const jobId = res.body.data.jobId

    // Worker A takes the job, calls the AI service, which never answers; A is killed with no chance to clean up.
    stub.state.delayMs = 60_000
    const a = spawnWorker({ AI_SERVICE_URL: stubUrl(), AI_JOB_LEASE_MS: '1000' })
    await waitFor(async () => stub.state.calls === 1)
    const held = await AiJob.findById(jobId).lean()
    expect(held).toMatchObject({ state: 'running', attempts: 1 })
    a.child.kill('SIGKILL')
    await a.exited

    // Worker B, another real process, with the AI service answering now.
    stub.state.delayMs = 0
    const b = spawnWorker({ AI_SERVICE_URL: stubUrl(), AI_JOB_LEASE_MS: '1000' })
    try {
      await waitFor(async () => (await AiJob.findById(jobId).lean()).state === 'done', 20_000)
      const done = await AiJob.findById(jobId).lean()
      expect(done).toMatchObject({ state: 'done', attempts: 2 })
      expect(done.lockedBy).not.toBe(held.lockedBy) // another worker finished it
      expect(await AiBrief.countDocuments({ leadId: lead._id })).toBe(1)
      const callsAtDone = stub.state.calls
      expect(callsAtDone).toBe(2) // the killed attempt and the one that finished

      // Longer than the lease and several polls: nothing runs the job again.
      await sleep(3000)
      expect(stub.state.calls).toBe(callsAtDone)
      expect(await AiBrief.countDocuments({ leadId: lead._id })).toBe(1)
      expect(await AiJob.findById(jobId).lean()).toMatchObject({ state: 'done', attempts: 2 })
    } finally {
      b.child.kill('SIGKILL')
      await b.exited
    }
  }, 60_000)
})
