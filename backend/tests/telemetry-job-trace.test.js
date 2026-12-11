// One trace from the HTTP request through the queued job to the AI service: the queuing request's traceparent is stored
// on the job document, the worker's job span is its child, and the call to the AI service carries the same trace.
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-base'
import request from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import AiJob from '../src/models/AiJob.js'
import { Lead } from '../src/models/CRM.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { resetAiBriefState } from '../src/services/aiBriefService.js'
import { drain } from '../src/services/aiJobService.js'
import { drainIndex, enqueueIndex } from '../src/services/ragIndexService.js'
import { flushTelemetry, shutdownTelemetry, startTelemetry } from '../src/telemetry/sdk.js'
import { withSpan } from '../src/telemetry/tracing.js'
import { startAiStub } from './aiStub.js'
import { bearer, seedOrg } from './helpers.js'

const quiet = { info: () => {}, warn: () => {}, error: () => {} }
const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-0[01]$/
let ctx, stub, exporter, saved

beforeAll(async () => {
  ctx = await seedOrg('Job trace')
  stub = await startAiStub()
  saved = { ...env }
  exporter = new InMemorySpanExporter()
  startTelemetry({ serviceName: 'test', exporter, instrument: true })
  await AiJob.syncIndexes()
})

beforeEach(async () => {
  Object.assign(env, {
    aiEnabled: true,
    aiServiceUrl: `http://127.0.0.1:${stub.server.address().port}`,
    aiInternalToken: 'test-ai-internal-token-0123',
    aiTimeoutMs: 5000,
  })
  Object.assign(stub.state, { calls: 0, bodies: [], headers: [], reply: null, delayMs: 0, aborted: 0 })
  resetAiBriefState()
  exporter.reset()
  await Promise.all([AiJob.deleteMany({}), RagIndexJob.deleteMany({})])
})

afterAll(async () => {
  Object.assign(env, saved)
  await shutdownTelemetry()
  await new Promise((resolve) => stub.server.close(resolve))
})

const finished = async () => {
  await flushTelemetry()
  return exporter.getFinishedSpans()
}

describe('brief job', () => {
  it('stores the request trace on the job; the worker span is its child; the AI call carries the same trace', async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Ravi', status: 'new', ownerId: ctx.users.owner._id })
    let requestTrace
    await withSpan('test.request', {}, async (span) => {
      requestTrace = span.spanContext()
      const res = await request(app).post(`/api/v1/ai/leads/${lead._id}/brief`).set(bearer(ctx.tokens.owner)).send({})
      expect(res.status).toBe(202)
    })
    const job = await AiJob.findOne({}).lean()
    expect(job.traceparent).toMatch(TRACEPARENT)
    expect(job.traceparent.split('-')[1]).toBe(requestTrace.traceId)

    await drain({ workerId: 'w1', log: quiet })

    const worker = (await finished()).find((s) => s.name === 'ai.job.lead_brief')
    expect(worker, 'the worker span').toBeDefined()
    expect(worker.spanContext().traceId).toBe(requestTrace.traceId)
    expect(worker.parentSpanContext?.spanId).toBe(job.traceparent.split('-')[2])
    expect(worker.attributes['nimbus.outcome']).toBe('done')
    // The call to the AI service sent the trace on, so FastAPI's spans join it.
    expect(stub.state.headers.at(-1).traceparent).toMatch(new RegExp(`^00-${requestTrace.traceId}-`))
  })
  it('a job queued with tracing off has no traceparent and still runs', async () => {
    await shutdownTelemetry()
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Ravi', status: 'new', ownerId: ctx.users.owner._id })
    const res = await request(app).post(`/api/v1/ai/leads/${lead._id}/brief`).set(bearer(ctx.tokens.owner)).send({})
    expect(res.status).toBe(202)
    expect((await AiJob.findOne({}).lean()).traceparent).toBeUndefined()
    expect(await drain({ workerId: 'w1', log: quiet })).toBe(1)
    exporter = new InMemorySpanExporter()
    startTelemetry({ serviceName: 'test', exporter, instrument: true })
  })
})

describe('search-index job', () => {
  it("keeps the first writer's trace on the queued job and resumes it in the worker", async () => {
    const lead = await Lead.create({ orgId: ctx.org._id, name: 'Ann', status: 'new', ownerId: ctx.users.owner._id })
    let first
    await withSpan('test.write1', {}, async (span) => {
      first = span.spanContext()
      await enqueueIndex(ctx.org._id, 'lead', lead._id, 'index')
    })
    await withSpan('test.write2', {}, () => enqueueIndex(ctx.org._id, 'lead', lead._id, 'index'))
    const job = await RagIndexJob.findOne({}).lean()
    expect(job.traceparent.split('-')[1]).toBe(first.traceId)

    await drainIndex({ workerId: 'w1', log: quiet })
    const span = (await finished()).find((s) => s.name === 'ai.job.index')
    expect(span.spanContext().traceId).toBe(first.traceId)
  })
})
