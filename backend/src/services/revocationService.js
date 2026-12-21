// @ts-check
// Who was removed while their access token was still good (audit R2-02, ADR 0036). The auth middleware asks `isRevoked`
// on every request, but the answer comes from a set this process reloads at most every REVOCATION_CACHE_MS, so a request
// costs no database lookup; a removal seen by this process counts at once, one made on another replica within that time.
import { env } from '../config/index.js'
import RevokedUser from '../models/RevokedUser.js'
import { ttlToMs } from '../utils/duration.js'

export const REVOCATION_CACHE_MS = 5000

/** @type {{ ids: Set<string>, loadedAt: number, loading: Promise<void> | null }} */
const cache = { ids: new Set(), loadedAt: 0, loading: null }

/**
 * Writes the revocation row, for use inside the removal's transaction. Call `noteRevoked` once it has committed.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {{ session?: import('mongoose').ClientSession }} [options]
 * @returns {Promise<void>}
 */
export async function revoke(userId, orgId, { session } = {}) {
  await RevokedUser.create([{ userId, orgId, expiresAt: new Date(Date.now() + ttlToMs(env.accessTokenTtl)) }], {
    session,
  })
}

/**
 * Makes this process refuse the user at once, without waiting for the next reload.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @returns {void}
 */
export function noteRevoked(userId) {
  cache.ids.add(String(userId))
}

async function reload() {
  try {
    const rows = await RevokedUser.find({ expiresAt: { $gt: new Date() } }, { userId: 1 }).lean()
    const fresh = new Set(rows.map((r) => String(r.userId)))
    // A revocation noted a moment ago and not yet visible to this read is kept until the next reload.
    cache.ids = fresh
  } catch {
    // The database being unreachable must not lock everyone out: keep the last set.
  }
  cache.loadedAt = Date.now()
  cache.loading = null
}

/**
 * @param {string} userId
 * @returns {Promise<boolean>}
 */
export async function isRevoked(userId) {
  if (Date.now() - cache.loadedAt > REVOCATION_CACHE_MS) {
    cache.loading ??= reload()
    await cache.loading
  }
  return cache.ids.has(userId)
}

/** Forgets what was loaded, so the next request reads the database (tests, and a clean start). */
export function resetRevocationCache() {
  cache.ids = new Set()
  cache.loadedAt = 0
  cache.loading = null
}
