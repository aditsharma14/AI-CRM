// The revocation set under stress: a revocation noted while a reload is reading is kept (audit R3-04), and a reload that
// hangs or fails neither holds requests nor drops the last set (R3-05, N4-02).
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import RevokedUser from '../src/models/RevokedUser.js'
import { isRevoked, noteRevoked, resetRevocationCache, revocationTuning } from '../src/services/revocationService.js'
import { bearer, seedOrg } from './helpers.js'

const ID = '64b7f0c2a1b2c3d4e5f60718'
/** A stand-in for `RevokedUser.find(...)`: the chain is inert and `lean()` is the read. */
const fakeFind = (read) => {
  const chain = { sort: () => chain, maxTimeMS: () => chain, lean: read }
  return chain
}

beforeEach(() => resetRevocationCache())
afterEach(() => {
  vi.restoreAllMocks()
  revocationTuning.reloadTimeoutMs = 1000
})

describe('a revocation noted while a reload is reading', () => {
  it('is still refused when the read lands without it', async () => {
    let release
    vi.spyOn(RevokedUser, 'find').mockReturnValue(
      fakeFind(() => new Promise((resolve) => (release = () => resolve([])))),
    )
    const reading = isRevoked('someone-else') // starts the reload and holds its read open
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    noteRevoked(ID)
    release()
    await reading
    expect(await isRevoked(ID)).toBe(true)
  })

  it('keeps the role a demoted member was given, not just the fact', async () => {
    let release
    vi.spyOn(RevokedUser, 'find').mockReturnValue(
      fakeFind(() => new Promise((resolve) => (release = () => resolve([])))),
    )
    const reading = isRevoked('x')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    noteRevoked(ID, { role: 'member' })
    release()
    await reading
    expect(await isRevoked(ID, 'admin')).toBe(true)
    expect(await isRevoked(ID, 'member')).toBe(false)
  })
})

describe('a reload that hangs or fails', () => {
  it('a hung read is given up after the timeout and the last set is kept', async () => {
    revocationTuning.reloadTimeoutMs = 50
    noteRevoked(ID) // the last set
    vi.spyOn(RevokedUser, 'find').mockReturnValue(fakeFind(() => new Promise(() => {})))
    const started = Date.now()
    expect(await isRevoked(ID)).toBe(true)
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('a rejected read keeps the last set too', async () => {
    noteRevoked(ID)
    vi.spyOn(RevokedUser, 'find').mockReturnValue(fakeFind(() => Promise.reject(new Error('mongo went away'))))
    expect(await isRevoked(ID)).toBe(true)
    expect(await isRevoked('nobody')).toBe(false)
  })

  it('a request is answered while the read hangs, instead of waiting for it', async () => {
    revocationTuning.reloadTimeoutMs = 50
    const { tokens } = await seedOrg('Hung revocation')
    vi.spyOn(RevokedUser, 'find').mockReturnValue(fakeFind(() => new Promise(() => {})))
    const started = Date.now()
    const res = await request(app).get('/api/v1/leads').set(bearer(tokens.owner))
    expect(res.status).toBe(200)
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('a request is answered when the read fails (fail open)', async () => {
    const { tokens } = await seedOrg('Failed revocation')
    vi.spyOn(RevokedUser, 'find').mockReturnValue(fakeFind(() => Promise.reject(new Error('boom'))))
    expect((await request(app).get('/api/v1/leads').set(bearer(tokens.owner))).status).toBe(200)
  })

  it('the read carries a server-side time limit', async () => {
    const calls = []
    vi.spyOn(RevokedUser, 'find').mockReturnValue({
      sort() {
        return this
      },
      maxTimeMS(ms) {
        calls.push(ms)
        return this
      },
      lean: () => Promise.resolve([]),
    })
    await isRevoked('x')
    expect(calls).toEqual([revocationTuning.reloadTimeoutMs])
  })
})
