// A request line or headers Node refuses before Express sees them (a 100 kB query string) used to get a bare 431 with no
// body; it now gets the same envelope as every other error (audit N4-05).
import net from 'node:net'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { handleClientError } from '../src/utils/clientError.js'

let server
let port
beforeAll(async () => {
  server = app.listen(0)
  server.on('clientError', handleClientError)
  await new Promise((r) => server.once('listening', r))
  port = server.address().port
})
afterAll(() => new Promise((r) => server.close(r)))

/** Sends raw bytes and returns what the server wrote back before it closed. */
const raw = (text) =>
  new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1', () => socket.write(text))
    let data = ''
    socket.on('data', (d) => (data += d))
    socket.on('close', () => resolve(data))
    socket.on('error', () => resolve(data))
  })
const bodyOf = (response) => JSON.parse(response.slice(response.indexOf('\r\n\r\n') + 4))

describe('a request Node refuses before Express', () => {
  it('a 100 kB query string is a 431 in the envelope', async () => {
    const res = await raw(
      `GET /api/v1/search?q=${'a'.repeat(100_000)} HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n`,
    )
    expect(res.startsWith('HTTP/1.1 431')).toBe(true)
    expect(res).toMatch(/content-type: application\/json/i)
    expect(bodyOf(res)).toEqual({
      success: false,
      data: null,
      error: { code: 'HEADERS_TOO_LARGE', message: 'The request line or its headers are too large.' },
      meta: null,
    })
  })

  it('a header of 100 kB is the same', async () => {
    const res = await raw(
      `GET /api/v1/health HTTP/1.1\r\nHost: x\r\nX-Big: ${'b'.repeat(100_000)}\r\nConnection: close\r\n\r\n`,
    )
    expect(res.startsWith('HTTP/1.1 431')).toBe(true)
    expect(bodyOf(res).error.code).toBe('HEADERS_TOO_LARGE')
  })

  it('a malformed request is a 400 in the envelope', async () => {
    const res = await raw('GET / HTTP/1.1\r\nBad Header Line\r\n\r\n')
    expect(res.startsWith('HTTP/1.1 400')).toBe(true)
    expect(bodyOf(res).error.code).toBe('BAD_REQUEST')
  })

  it('a normal request still works on the same listener', async () => {
    const res = await raw('GET /api/v1/health HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')
    expect(res.startsWith('HTTP/1.1 200')).toBe(true)
  })
})
