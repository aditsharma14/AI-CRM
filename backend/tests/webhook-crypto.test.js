// Signing and sealing for webhooks (src/utils/webhookCrypto.js): HMAC-SHA256 over "timestamp.body", the replay window a
// receiver applies, two signatures while a secret is rotated, and the AES-256-GCM seal with a key id.
import { describe, expect, it } from 'vitest'

import { newSecret, open, seal, signatureHeader, verifySignature } from '../src/utils/webhookCrypto.js'

const BODY = JSON.stringify({ id: 'evt_1', type: 'lead.created' })
const NOW = 1_800_000_000

describe('signing', () => {
  const secret = newSecret()

  it('a secret is long, prefixed and different every time', () => {
    expect(secret).toMatch(/^whsec_/)
    expect(secret.length).toBeGreaterThanOrEqual(46)
    expect(newSecret()).not.toBe(secret)
  })

  it('the header carries the timestamp and a v1 signature the receiver can verify', () => {
    const header = signatureHeader([secret], NOW, BODY)
    expect(header).toMatch(/^t=1800000000,v1=[0-9a-f]{64}$/)
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW })).toEqual({ ok: true })
  })

  it('a changed body, a wrong secret or a missing header fails', () => {
    const header = signatureHeader([secret], NOW, BODY)
    expect(verifySignature({ header, body: BODY + ' ', secrets: [secret], now: NOW })).toMatchObject({ ok: false })
    expect(verifySignature({ header, body: BODY, secrets: [newSecret()], now: NOW })).toMatchObject({ ok: false })
    expect(verifySignature({ header: '', body: BODY, secrets: [secret], now: NOW })).toMatchObject({ ok: false })
    expect(verifySignature({ header: 'garbage', body: BODY, secrets: [secret], now: NOW })).toMatchObject({ ok: false })
  })

  it('the timestamp is signed: moving it breaks the signature', () => {
    const header = signatureHeader([secret], NOW, BODY)
    const moved = header.replace(`t=${NOW}`, `t=${NOW + 5}`)
    expect(verifySignature({ header: moved, body: BODY, secrets: [secret], now: NOW + 5 })).toMatchObject({ ok: false })
  })

  it('replay: a correct signature older than the window is refused; one inside it is not', () => {
    const header = signatureHeader([secret], NOW, BODY)
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW + 299 })).toEqual({ ok: true })
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW + 301 })).toEqual({
      ok: false,
      reason: 'timestamp outside the replay window',
    })
    // A timestamp from the future is as suspect as one from the past.
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW - 301 })).toMatchObject({ ok: false })
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW + 50, toleranceSec: 10 })).toMatchObject({
      ok: false,
    })
  })

  it('rotation overlap: both signatures are sent, and either secret verifies', () => {
    const next = newSecret()
    const header = signatureHeader([next, secret], NOW, BODY)
    expect(header.split(',v1=')).toHaveLength(3)
    expect(verifySignature({ header, body: BODY, secrets: [secret], now: NOW })).toEqual({ ok: true })
    expect(verifySignature({ header, body: BODY, secrets: [next], now: NOW })).toEqual({ ok: true })
  })
})

describe('sealing', () => {
  const key = Buffer.alloc(32, 7)
  const other = Buffer.alloc(32, 9)

  it('opens what it sealed, tagged with the key id; the ciphertext is not the secret', () => {
    const secret = newSecret()
    const sealed = seal(secret, { id: 'k1', key })
    expect(sealed.keyId).toBe('k1')
    expect(sealed.sealed).not.toContain(secret)
    expect(open(sealed, [{ id: 'k1', key }])).toBe(secret)
  })

  it('seals differently each time (a fresh nonce)', () => {
    expect(seal('x', { id: 'k1', key }).sealed).not.toBe(seal('x', { id: 'k1', key }).sealed)
  })

  it('finds the key by its id, so an old secret opens while a new key is in use', () => {
    const old = seal('old-secret', { id: 'k1', key })
    const ring = [
      { id: 'k2', key: other },
      { id: 'k1', key },
    ]
    expect(open(old, ring)).toBe('old-secret')
  })

  it('refuses an unknown key id, a wrong key and a tampered ciphertext', () => {
    const sealed = seal('s', { id: 'k1', key })
    expect(() => open(sealed, [{ id: 'k2', key }])).toThrow('No webhook key with id "k1" is configured.')
    expect(() => open(sealed, [{ id: 'k1', key: other }])).toThrow()
    const bytes = Buffer.from(sealed.sealed, 'base64url')
    bytes[bytes.length - 1] ^= 1
    expect(() => open({ ...sealed, sealed: bytes.toString('base64url') }, [{ id: 'k1', key }])).toThrow()
  })

  it('a ciphertext sealed for one key id does not open under another key id', () => {
    const sealed = seal('s', { id: 'k1', key })
    expect(() => open({ ...sealed, keyId: 'k2' }, [{ id: 'k2', key }])).toThrow()
  })
})

// Written after a Stryker run (docs/testing.md): the edges of the receiver's check.
describe('verifySignature edges', () => {
  const secret = newSecret()
  const header = signatureHeader([secret], NOW, BODY)
  const verify = (h, extra = {}) => verifySignature({ header: h, body: BODY, secrets: [secret], now: NOW, ...extra })

  it.each([
    ['no timestamp', header.split(',')[1]],
    ['a timestamp that is not a number', `t=abc,${header.split(',')[1]}`],
    ['a timestamp that is not a whole number', `t=1.5,${header.split(',')[1]}`],
    ['no signature', `t=${NOW}`],
  ])('%s is a malformed header', (_name, h) => {
    expect(verify(h)).toEqual({ ok: false, reason: 'malformed header' })
  })

  it('a timestamp exactly at the tolerance is accepted, one second past it is not', () => {
    expect(verify(header, { now: NOW + 300 })).toEqual({ ok: true })
    expect(verify(header, { now: NOW + 301 })).toEqual({ ok: false, reason: 'timestamp outside the replay window' })
  })

  it('a wrong signature says so, and a signature of the wrong length is a mismatch, not an exception', () => {
    expect(verify(`t=${NOW},v1=aa`)).toEqual({ ok: false, reason: 'signature mismatch' })
    expect(verify(header, { secrets: [newSecret()] })).toEqual({ ok: false, reason: 'signature mismatch' })
  })

  it('accepts when only one of several secrets matches (rotation)', () => {
    expect(verify(header, { secrets: [newSecret(), secret] })).toEqual({ ok: true })
  })

  it('reads the timestamp wherever it sits in the header', () => {
    const [t, v1] = header.split(',')
    expect(verify(`${v1},${t}`)).toEqual({ ok: true })
  })

  it('uses the clock when no time is given', () => {
    const fresh = signatureHeader([secret], Math.floor(Date.now() / 1000), BODY)
    expect(verifySignature({ header: fresh, body: BODY, secrets: [secret] })).toEqual({ ok: true })
  })
})
