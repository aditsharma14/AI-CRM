// @ts-check
// Webhook secrets and signatures. A secret is shown once and kept sealed (AES-256-GCM, with the id of the key that sealed
// it, so WEBHOOK_SECRET_KEY can change later). A delivery is signed with HMAC-SHA256 over "<timestamp>.<body>", so the
// timestamp is covered and a receiver can reject a replay (verifySignature is the receiver's side, kept here so the
// docs and the tests show exactly what to do).
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

/** @typedef {{ id: string, key: Buffer }} KeyEntry */
/** @typedef {{ keyId: string, sealed: string }} Sealed */

export const REPLAY_WINDOW_SECONDS = 300

/** @returns {string} A new signing secret, "whsec_" and 32 random bytes. */
export const newSecret = () => `whsec_${randomBytes(32).toString('base64url')}`

/**
 * @param {string} plain
 * @param {KeyEntry} key
 * @returns {Sealed} iv, tag and ciphertext in one base64url string; the key id is bound in as associated data.
 */
export function seal(plain, { id, key }) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(Buffer.from(id))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return { keyId: id, sealed: Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url') }
}

/**
 * @param {Sealed} sealed
 * @param {KeyEntry[]} keys Every key this process knows; the one named by `sealed.keyId` is used.
 * @returns {string}
 * @throws {Error} The key id is unknown, or the key or ciphertext is wrong.
 */
export function open({ keyId, sealed }, keys) {
  const entry = keys.find((k) => k.id === keyId)
  if (!entry) throw new Error(`No webhook key with id "${keyId}" is configured.`)
  const raw = Buffer.from(sealed, 'base64url')
  const decipher = createDecipheriv('aes-256-gcm', entry.key, raw.subarray(0, 12))
  decipher.setAAD(Buffer.from(keyId))
  decipher.setAuthTag(raw.subarray(12, 28))
  return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')
}

/**
 * @param {string} secret
 * @param {number} timestamp Unix seconds.
 * @param {string} body
 * @returns {string} Hex.
 */
const mac = (secret, timestamp, body) => createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')

/**
 * The `X-Nimbus-Signature` header: the timestamp and one v1 signature per secret (two while one is being rotated out).
 * @param {string[]} secrets Newest first.
 * @param {number} timestamp
 * @param {string} body
 * @returns {string}
 */
export function signatureHeader(secrets, timestamp, body) {
  return [`t=${timestamp}`, ...secrets.map((s) => `v1=${mac(s, timestamp, body)}`)].join(',')
}

/**
 * What a receiver does: parse the header, refuse a timestamp outside the window, and accept if any v1 matches any of
 * its secrets (constant-time compare).
 * @param {{ header: string, body: string, secrets: string[], now?: number, toleranceSec?: number }} input
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
export function verifySignature({
  header,
  body,
  secrets,
  now = Math.floor(Date.now() / 1000),
  toleranceSec = REPLAY_WINDOW_SECONDS,
}) {
  const parts = header.split(',')
  const t = parts.find((p) => p.startsWith('t='))
  const timestamp = t ? Number(t.slice(2)) : NaN
  const signatures = parts.filter((p) => p.startsWith('v1=')).map((p) => p.slice(3))
  if (!Number.isInteger(timestamp) || signatures.length === 0) return { ok: false, reason: 'malformed header' }
  if (Math.abs(now - timestamp) > toleranceSec) return { ok: false, reason: 'timestamp outside the replay window' }
  const match = secrets.some((secret) => {
    const expected = Buffer.from(mac(secret, timestamp, body), 'hex')
    return signatures.some((sig) => {
      const given = Buffer.from(sig, 'hex')
      return given.length === expected.length && timingSafeEqual(given, expected)
    })
  })
  return match ? { ok: true } : { ok: false, reason: 'signature mismatch' }
}
