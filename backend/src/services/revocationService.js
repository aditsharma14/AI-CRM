// @ts-check
// Whose access tokens are no longer good, though they are still signed and unexpired (audit R2-02, N4-01, ADR 0036, 0037).
// A removed member: every token is refused. A re-roled member: a token that names another role than the one they have now
// is refused, so a demotion takes effect at once and the next refresh carries the new role. The auth middleware asks
// `isRevoked` on every request; the answer comes from a map this process reloads at most every REVOCATION_CACHE_MS, so a
// request costs no database lookup. A change seen by this process counts at once, one made on another replica within that time.
import { env } from '../config/index.js'
import RevokedUser from '../models/RevokedUser.js'
import { ttlToMs } from '../utils/duration.js'

export const REVOCATION_CACHE_MS = 5000
/** How long a reload may take before the last map is kept (audit R3-05, N4-02). Tests change it. */
export const revocationTuning = { reloadTimeoutMs: 1000 }

/** `null`: removed. A string: the role they have now. */
/** @typedef {string | null} Standing */

/** @type {{ ids: Map<string, Standing>, loadedAt: number, loading: Promise<void> | null, noted: Map<string, Standing> | null }} */
const cache = { ids: new Map(), loadedAt: 0, loading: null, noted: null }

/**
 * Writes the revocation row, for use inside the transaction of a removal or a role change. Call `noteRevoked` once it has
 * committed.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {{ session?: import('mongoose').ClientSession, role?: string }} [options] `role`: the new role of a member who stays.
 * @returns {Promise<void>}
 */
export async function revoke(userId, orgId, { session, role } = {}) {
  await RevokedUser.create(
    [{ userId, orgId, ...(role ? { role } : {}), expiresAt: new Date(Date.now() + ttlToMs(env.accessTokenTtl)) }],
    { session },
  )
}

/**
 * Makes this process refuse the old tokens at once, without waiting for the next reload.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string} [role] The new role of a member who stays; none for a removed one.
 * @returns {void}
 */
export function noteRevoked(userId, role) {
  cache.ids.set(String(userId), role ?? null)
  // A reload already reading the database may not see this yet: it must not throw it away when it lands (audit R3-04).
  cache.noted?.set(String(userId), role ?? null)
}

/** @returns {Promise<Map<string, Standing>>} */
async function readRows() {
  const rows = await RevokedUser.find({ expiresAt: { $gt: new Date() } }, { userId: 1, role: 1 })
    .sort({ createdAt: 1 })
    .maxTimeMS(revocationTuning.reloadTimeoutMs)
    .lean()
  // Oldest first, so the newest row of a user wins.
  return new Map(rows.map((r) => [String(r.userId), r.role ?? null]))
}

async function reload() {
  const noted = new Map()
  cache.noted = noted
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  try {
    const fresh = await Promise.race([
      readRows(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('revocation reload timed out')), revocationTuning.reloadTimeoutMs)
      }),
    ])
    cache.ids = new Map([.../** @type {Map<string, Standing>} */ (fresh), ...noted])
  } catch {
    // The database being unreachable or slow must not lock everyone out, nor hold every request: keep the last set.
  } finally {
    clearTimeout(timer)
    cache.noted = null
  }
  cache.loadedAt = Date.now()
  cache.loading = null
}

/**
 * @param {string} userId
 * @param {string} [role] The role named by the token.
 * @returns {Promise<boolean>}
 */
export async function isRevoked(userId, role) {
  if (Date.now() - cache.loadedAt > REVOCATION_CACHE_MS) {
    cache.loading ??= reload()
    await cache.loading
  }
  const standing = cache.ids.get(userId)
  if (standing === undefined) return false
  return standing === null || standing !== role
}

/** Forgets what was loaded, so the next request reads the database (tests, and a clean start). */
export function resetRevocationCache() {
  cache.ids = new Map()
  cache.loadedAt = 0
  cache.loading = null
  cache.noted = null
}
