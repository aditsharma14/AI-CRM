// /health says the process is up (the restart check); /ready says it can serve: MongoDB answers. Found by the 2026-12-20
// Mongo-down drill, where /health stayed 200 while every real request failed. Compose uses /ready for the api.
import { readFileSync } from 'node:fs'

import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import YAML from 'yaml'

import app from '../src/app.js'

afterEach(() => vi.restoreAllMocks())

describe('GET /ready', () => {
  it('is 200 while MongoDB answers a ping', async () => {
    const res = await request(app).get('/ready')
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ success: true, data: { status: 'ready' } })
  })

  it('is a 503 in the usual envelope, with Retry-After, when the connection is down', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0)
    const res = await request(app).get('/ready')
    expect(res.status).toBe(503)
    expect(res.headers['retry-after']).toBe('5')
    expect(res.body).toMatchObject({ success: false, data: null, error: { code: 'SERVICE_UNAVAILABLE' } })
  })

  it('is a 503 when the connection looks up but the ping fails, and it does not hang', async () => {
    const client = mongoose.connection.getClient()
    vi.spyOn(client, 'db').mockReturnValue({ command: () => Promise.reject(new Error('server selection')) })
    const started = Date.now()
    const res = await request(app).get('/ready')
    expect(res.status).toBe(503)
    expect(Date.now() - started).toBeLessThan(3000)
  })

  it('stays 200 on /health while MongoDB is down: that one only says the process is alive', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0)
    expect((await request(app).get('/health')).status).toBe(200)
  })

  it('does not name anything about the database in its answer', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0)
    const body = JSON.stringify((await request(app).get('/ready')).body)
    expect(body).not.toMatch(/mongo|27017|replica/i)
  })
})

describe('compose', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
  it('the api service is healthy only when /ready answers, in the base file that the production overlay builds on', () => {
    const test = YAML.parse(read('docker-compose.yml')).services.api.healthcheck.test.join(' ')
    expect(test).toContain('/ready')
    expect(read('docker-compose.prod.yml')).not.toMatch(/\/health\b/)
  })
})
