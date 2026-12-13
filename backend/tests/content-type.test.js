// A request whose Content-Type is not a valid media type is a 415 in the envelope, not a 500 (found by Schemathesis: body-parser
// threw a plain TypeError on `Content-Type: ;`). Valid types, and requests with no body or no type, are untouched.
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'

const envelope = { success: false, data: null, meta: null }

describe('a malformed Content-Type', () => {
  it.each([';', 'json', '/', 'application/', ' ; charset=utf-8', 'text/plain;;'])(
    'is a 415 in the envelope: %j',
    async (type) => {
      const res = await request(app).post('/api/v1/auth/login').set('Content-Type', type).send('{}')
      expect(res.status).toBe(415)
      expect(res.body).toMatchObject({ ...envelope, error: { code: 'UNSUPPORTED_MEDIA_TYPE' } })
    },
  )

  it('leaves valid types alone, with or without parameters, and a request with no type', async () => {
    const json = await request(app)
      .post('/api/v1/auth/login')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send({ email: 'nobody@example.com', password: 'wrong-password-1' })
    expect(json.status).toBe(401)
    const none = await request(app).get('/api/v1/health')
    expect(none.status).toBe(200)
    const text = await request(app).post('/api/v1/auth/login').set('Content-Type', 'text/plain').send('hi')
    expect(text.status).toBe(400) // not JSON, so the body stays empty and validation refuses it
  })
})
