// The error envelope for failures outside the services: body parsing, rate limiting, unknown paths, Mongoose.
import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { errorHandler } from '../src/middleware/errorHandler.js'
import { Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { bearer, seedOrg } from './helpers.js'

/** The envelope's error branch with this status and code. */
const expectError = (res, status, code) => {
  expect(res.status).toBe(status)
  expect(res.headers['content-type']).toMatch(/application\/json/)
  expect(res.body).toMatchObject({ success: false, data: null, error: { code }, meta: null })
}

describe('request bodies', () => {
  it('malformed JSON -> 400 VALIDATION_ERROR naming the body', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('content-type', 'application/json').send('{bad')
    expectError(res, 400, 'VALIDATION_ERROR')
    expect(res.body.error.message).toBe('body: malformed JSON.')
  })

  it('a body over the size limit -> 413 PAYLOAD_TOO_LARGE', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: 'a@b.co', password: 'x'.repeat(200 * 1024) })
    expectError(res, 413, 'PAYLOAD_TOO_LARGE')
    expect(res.body.error.message).toBe('body: the request body is too large.')
  })
})

describe('unknown paths', () => {
  it.each([
    ['get', '/api/v1/nope'],
    ['get', '/api/v1/nope/deeper'],
    ['post', '/api/v1/nope'],
    ['get', '/api/v1/dashboards'],
    ['get', '/api/v1/searching'],
  ])('a guest: %s %s -> 404, not 401', async (method, path) => {
    const res = await request(app)[method](path)
    expectError(res, 404, 'NOT_FOUND')
  })

  it('a signed-in user: GET /api/v1/nope -> 404', async () => {
    const { tokens } = await seedOrg('Paths')
    expectError(await request(app).get('/api/v1/nope').set(bearer(tokens.member)), 404, 'NOT_FOUND')
  })

  it('known resources still need a token: GET /api/v1/contacts, /search, /dashboard/overview -> 401', async () => {
    for (const path of ['/api/v1/contacts', '/api/v1/search?q=a', '/api/v1/dashboard/overview']) {
      expectError(await request(app).get(path), 401, 'UNAUTHORIZED')
    }
  })

  // Documented in CLAUDE.md §3: each resource router authenticates before matching its own routes.
  it('an unknown path under a known resource is still 401 for a guest', async () => {
    expectError(await request(app).get('/api/v1/leads/x/y'), 401, 'UNAUTHORIZED')
  })
})

describe('Mongoose errors', () => {
  // Real Mongoose errors through the real errorHandler. Zod rejects these inputs first in the API,
  // so a route can only reach them through stored data or a code path that skips validation.
  const throwing = (makeError) =>
    express()
      .get('/', async () => {
        throw await makeError()
      })
      .use(errorHandler)

  it('ValidationError -> 400 "field: message" per field, no model or "Path" wording', async () => {
    const err = new Lead({ status: 'bogus' }).validateSync()
    const res = await request(throwing(() => err)).get('/')
    expectError(res, 400, 'VALIDATION_ERROR')
    expect(res.body.error.message).toBe(
      'name: is required; orgId: is required; ownerId: is required; ' +
        'status: must be one of new, contacted, qualified, unqualified, converted',
    )
    expect(res.body.error.message).not.toMatch(/Lead|validation failed|Path/)
  })

  it('any other validator keeps its own wording, without "Path" or the full stop', async () => {
    const id = '64b7f0000000000000000001'
    const err = new Deal({
      orgId: id,
      title: 'D',
      value: -1,
      currency: 'USD',
      stageKey: 'new',
      ownerId: id,
    }).validateSync()
    const res = await request(throwing(() => err)).get('/')
    expectError(res, 400, 'VALIDATION_ERROR')
    expect(res.body.error.message).toBe('value: (-1) is less than minimum allowed value (0)')
  })

  it('a cast failure inside a ValidationError names the field', async () => {
    const err = new Deal({
      orgId: 'nope',
      title: 'D',
      value: 1,
      currency: 'USD',
      stageKey: 'new',
      ownerId: 'nope',
    }).validateSync()
    const res = await request(throwing(() => err)).get('/')
    expectError(res, 400, 'VALIDATION_ERROR')
    expect(res.body.error.message).toBe('orgId: invalid id; ownerId: invalid id')
  })

  it('CastError on _id -> 400 "id: invalid id"', async () => {
    const res = await request(
      throwing(() =>
        Lead.findById('not-an-id').then(
          () => new Error('should have thrown'),
          (e) => e,
        ),
      ),
    ).get('/')
    expectError(res, 400, 'VALIDATION_ERROR')
    expect(res.body.error.message).toBe('id: invalid id')
  })

  it('CastError on another path names that path; a non-id cast says "invalid value"', async () => {
    const id = await request(
      throwing(() =>
        Lead.find({ companyId: 'x' }).then(
          () => new Error('should have thrown'),
          (e) => e,
        ),
      ),
    ).get('/')
    expect(id.body.error.message).toBe('companyId: invalid id')
    const num = await request(
      throwing(() =>
        Deal.find({ value: 'lots' }).then(
          () => new Error('should have thrown'),
          (e) => e,
        ),
      ),
    ).get('/')
    expectError(num, 400, 'VALIDATION_ERROR')
    expect(num.body.error.message).toBe('value: invalid value')
  })
})

describe('MongoDB unavailable', () => {
  // Found by the 2026-12-20 Mongo-down drill: writes were a 500 after ~10 s and reads hung. A database that cannot be
  // reached is the service being unavailable: 503 with Retry-After, so a client backs off instead of reporting a bug.
  const appThrowing = (err) => {
    const a = express()
    a.get('/boom', (_req, _res, next) => next(err))
    a.use(errorHandler)
    return a
  }
  it.each([
    ['MongooseServerSelectionError', 'MongooseServerSelectionError'],
    ['MongoNetworkError', 'MongoNetworkError'],
    ['MongoNetworkTimeoutError', 'MongoNetworkTimeoutError'],
    ['MongoServerSelectionError', 'MongoServerSelectionError'],
  ])('%s -> 503 SERVICE_UNAVAILABLE with Retry-After', async (_label, name) => {
    const err = Object.assign(new Error('connect ECONNREFUSED mongo:27017'), { name })
    const res = await request(appThrowing(err)).get('/boom')
    expectError(res, 503, 'SERVICE_UNAVAILABLE')
    expect(res.headers['retry-after']).toBe('5')
    expect(JSON.stringify(res.body)).not.toContain('27017')
  })
  // Audit N5-08: with the database hung, requests in flight when the driver's monitor times out get a pool error, which has
  // a name of its own; 20 of 30 requests were a 500 in the round 5 run.
  it.each(['PoolClearedOnNetworkError', 'PoolClearedError', 'PoolClosedError', 'WaitQueueTimeoutError'])(
    'the driver pool error %s -> 503 SERVICE_UNAVAILABLE with Retry-After (audit N5-08)',
    async (name) => {
      const err = Object.assign(new Error('Connection to mongo:27017 interrupted due to server monitor timeout'), {
        name,
      })
      const res = await request(appThrowing(err)).get('/boom')
      expectError(res, 503, 'SERVICE_UNAVAILABLE')
      expect(res.headers['retry-after']).toBe('5')
    },
  )
  it('a real driver network error subclass (whatever its name) -> 503 (audit N5-08)', async () => {
    const { default: mongoose } = await import('mongoose')
    class SomeFutureNetworkError extends mongoose.mongo.MongoNetworkError {}
    const res = await request(appThrowing(new SomeFutureNetworkError('socket closed'))).get('/boom')
    expectError(res, 503, 'SERVICE_UNAVAILABLE')
  })
  it('a buffering timeout (the connection is down and the query waited) -> 503 too', async () => {
    const err = new Error('Operation `leads.find()` buffering timed out after 3000ms')
    const res = await request(appThrowing(err)).get('/boom')
    expectError(res, 503, 'SERVICE_UNAVAILABLE')
  })
  it('an ordinary bug is still a 500', async () => {
    const res = await request(appThrowing(new Error('boom'))).get('/boom')
    expectError(res, 500, 'INTERNAL_ERROR')
  })
})

describe('MongoDB unavailable, through the real app (regression for the 2026-12-20 drill)', () => {
  // Added after the fact: the first fix shipped with a handler-level test written in the same step as the code, never seen
  // failing. These go through a real route with a real driver error, and fail on the code before that fix (a 500).
  it('a driver server-selection error on a read is a 503 with Retry-After, not a 500', async () => {
    const { bearer, seedOrg } = await import('./helpers.js')
    const { default: mongoose } = await import('mongoose')
    const { vi } = await import('vitest')
    const org = await seedOrg('Down')
    const failure = new mongoose.Error.MongooseServerSelectionError('no primary')
    // A query whose every chained call (.sort, .limit, .lean, ...) returns itself and which rejects when awaited.
    const query = new Proxy({}, { get: (_t, key) => (key === 'then' ? (_ok, no) => no(failure) : () => query) })
    const spy = vi.spyOn(Lead, 'find').mockImplementation(() => query)
    try {
      const res = await request(app).get('/api/v1/leads').set(bearer(org.tokens.owner))
      expectError(res, 503, 'SERVICE_UNAVAILABLE')
      expect(res.headers['retry-after']).toBe('5')
    } finally {
      spy.mockRestore()
    }
  })

  it('connectDB asks the driver to give up in seconds, not ten, and Mongoose to stop buffering after three', async () => {
    const { vi } = await import('vitest')
    const { default: mongoose } = await import('mongoose')
    const { connectDB, env } = await import('../src/config/index.js')
    const connect = vi.spyOn(mongoose, 'connect').mockResolvedValue(mongoose)
    try {
      await connectDB()
      expect(connect).toHaveBeenCalledWith(env.mongoUri, expect.objectContaining({ serverSelectionTimeoutMS: 3000 }))
      expect(mongoose.get('bufferTimeoutMS')).toBe(3000)
    } finally {
      connect.mockRestore()
    }
  })
})
