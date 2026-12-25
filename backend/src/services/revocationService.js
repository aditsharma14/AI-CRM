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

/**
 * What this process knows about one user: removed (every token refused), the role they have now (a token naming another is
 * refused), the lowest token version still good (after a password change or reset).
 * @typedef {{ removed: boolean, role: string | null, minVersion: number }} Standing
 */

/** @type {{ ids: Map<string, Standing>, loadedAt: number, loading: Promise<void> | null, noted: Map<string, Standing> | null }} */
const cache = { ids: new Map(), loadedAt: 0, loading: null, noted: null }

/**
 * Writes the revocation row, for use inside the transaction of a removal, a role change or a password change. Call
 * `noteRevoked` once it has committed.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {{ session?: import('mongoose').ClientSession, role?: string, minVersion?: number }} [options] `role`: the new role of a
 *   member who stays. `minVersion`: the token version after a password change. Neither: the member was removed.
 * @returns {Promise<void>}
 */
export async function revoke(userId, orgId, { session, role, minVersion } = {}) {
  await RevokedUser.create(
    [
      {
        userId,
        orgId,
        ...(role ? { role } : {}),
        ...(minVersion === undefined ? {} : { minVersion }),
        expiresAt: new Date(Date.now() + ttlToMs(env.accessTokenTtl)),
      },
    ],
    { session },
  )
}

/**
 * Folds one change into what is known of a user. A removal is final; the newest role wins; the highest version wins.
 * @param {Standing | undefined} was
 * @param {{ role?: string | null, minVersion?: number | null }} change Neither: a removal.
 * @returns {Standing}
 */
function merge(was, { role, minVersion }) {
  const base = was ?? { removed: false, role: null, minVersion: 0 }
  if (!role && minVersion == null) return { ...base, removed: true }
  return { removed: base.removed, role: role ?? base.role, minVersion: Math.max(base.minVersion, minVersion ?? 0) }
}

/**
 * Makes this process refuse the old tokens at once, without waiting for the next reload.
 * @param {string | import('mongoose').Types.ObjectId} userId
 * @param {{ role?: string, minVersion?: number }} [change] A member who stays: their new role, or token version. None: removed.
 * @returns {void}
 */
export function noteRevoked(userId, change = {}) {
  const id = String(userId)
  cache.ids.set(id, merge(cache.ids.get(id), change))
  // A reload already reading the database may not see this yet: it must not throw it away when it lands (audit R3-04).
  cache.noted?.set(id, merge(cache.noted.get(id), change))
}

/** @returns {Promise<Map<string, Standing>>} */
async function readRows() {
  const rows = await RevokedUser.find({ expiresAt: { $gt: new Date() } }, { userId: 1, role: 1, minVersion: 1 })
    .sort({ createdAt: 1 })
    .maxTimeMS(revocationTuning.reloadTimeoutMs)
    .lean()
  /** @type {Map<string, Standing>} */
  const map = new Map()
  // Oldest first, folded the same way `noteRevoked` folds, so a reload and a note agree.
  for (const r of rows) map.set(String(r.userId), merge(map.get(String(r.userId)), r))
  return map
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
    const merged = new Map(/** @type {Map<string, Standing>} */ (fresh))
    // What this process noted while the read ran counts on top of what the database returned.
    for (const [id, standing] of noted) {
      const read = merged.get(id)
      merged.set(id, {
        removed: standing.removed || (read?.removed ?? false),
        role: standing.role ?? read?.role ?? null,
        minVersion: Math.max(standing.minVersion, read?.minVersion ?? 0),
      })
    }
    cache.ids = merged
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
 * @param {number} [tokenVersion] The `tv` the token carries (none: a token signed before versions, 0).
 * @returns {Promise<boolean>}
 */
export async function isRevoked(userId, role, tokenVersion = 0) {
  if (Date.now() - cache.loadedAt > REVOCATION_CACHE_MS) {
    cache.loading ??= reload()
    await cache.loading
  }
  const standing = cache.ids.get(userId)
  if (standing === undefined) return false
  return standing.removed || (standing.role !== null && standing.role !== role) || tokenVersion < standing.minVersion
}

/** Forgets what was loaded, so the next request reads the database (tests, and a clean start). */
export function resetRevocationCache() {
  cache.ids = new Map()
  cache.loadedAt = 0
  cache.loading = null
  cache.noted = null
}
