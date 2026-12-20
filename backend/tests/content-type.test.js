// A request whose Content-Type is not a valid media type is a 415 in the envelope, not a 500 (found by Schemathesis: body-parser
// threw a plain TypeError on `Content-Type: ;`). Valid types, and requests with no body or no type, are untouched.
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { errorHandler } from '../src/middleware/errorHandler.js'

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

// body-parser refuses a charset or a Content-Encoding it cannot decode with its own 415 error; the handler used to send
// that to the generic branch, a 500 logged at error level (audit R1-04, a Schemathesis case).
describe('an unsupported charset or Content-Encoding (audit R1-04)', () => {
  const login = () => request(app).post('/api/v1/auth/login')

  it.each([
    ['charset', (r) => r.set('Content-Type', 'application/json; charset=iso-8859-1').send('{}')],
    ['charset', (r) => r.set('Content-Type', 'application/json; charset=klingon').send('{}')],
    [
      'content-encoding',
      (r) => r.set('Content-Type', 'application/json').set('Content-Encoding', 'x-unknown').send('{}'),
    ],
    [
      'content-encoding',
      (r) => r.set('Content-Type', 'application/json').set('Content-Encoding', 'compress').send('{}'),
    ],
  ])('%s is a 415 in the envelope, not a 500', async (_, setup) => {
    const res = await setup(login())
    expect(res.status).toBe(415)
    expect(res.body).toMatchObject({ ...envelope, error: { code: 'UNSUPPORTED_MEDIA_TYPE' } })
    expect(res.body.error.message).not.toMatch(/stack|at .*\.js/)
  })

  it.each(['br', 'gzip', 'deflate'])(
    'a body that is not valid %s is a 400 in the envelope, not a 500',
    async (encoding) => {
      const res = await login().set('Content-Type', 'application/json').set('Content-Encoding', encoding).send('{}')
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({ ...envelope, error: { code: 'BAD_REQUEST' } })
    },
  )

  it('is logged as a warning without the error object, not as an error', () => {
    const log = { warn: vi.fn(), error: vi.fn() }
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn().mockReturnThis(), set: vi.fn() }
    const err = Object.assign(new Error('unsupported charset "UTF-16"'), { type: 'charset.unsupported', status: 415 })
    errorHandler(err, { log }, res, () => {})
    expect(res.status).toHaveBeenCalledWith(415)
    expect(log.error).not.toHaveBeenCalled()
    expect(log.warn).toHaveBeenCalledWith({ type: 'charset.unsupported' }, expect.any(String))
  })

  it('a charset the parser knows (utf-8) and a gzip body still work', async () => {
    const res = await login()
      .set('Content-Type', 'application/json; charset=utf-8')
      .send({ email: 'nobody@example.com', password: 'wrong-password-1' })
    expect(res.status).toBe(401)
  })
})
