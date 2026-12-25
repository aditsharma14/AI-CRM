// @ts-check
// Sessions: the access token, the serialized user, and the refresh-token families (issue, prune, cap).
import crypto from 'node:crypto'

import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { ttlToMs } from '../utils/duration.js'
import { unauthorized } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'

/** @typedef {InstanceType<typeof User>} UserDoc A hydrated User, including comparePassword(). */
/** @typedef {{ _id: unknown, name: string, plan: string, currency: string }} PopulatedOrg */
/** @typedef {InstanceType<typeof Organization>} OrgDoc */

/**
 * @typedef {object} SerializedUser What the client receives about the signed-in user.
 * @property {unknown} id
 * @property {string} name
 * @property {string} email
 * @property {string} role
 * @property {string | null} avatarUrl
 * @property {{ id: unknown, name?: string, plan?: string, currency?: string }} org
 */

/**
 * @typedef {object} Session
 * @property {string} accessToken
 * @property {string} rawRefresh Unhashed; auth.routes.js sets it as the httpOnly cookie.
 * @property {SerializedUser} user
 */

/**
 * @param {UserDoc} user
 * @param {boolean} [demo] True signs the `demo` claim: the user's org is a demo org and DEMO_MODE is on (ADR 0032).
 * @returns {string}
 */
function signAccessToken(user, demo = false) {
  // Boundary cast: config/index.js refuses to boot without JWT_ACCESS_SECRET,
  // but that check lives in unchecked JS, so its type is still string | undefined.
  const secret = /** @type {string} */ (env.jwtAccessSecret)
  return jwt.sign(
    {
      sub: user._id.toString(),
      orgId: user.orgId.toString(),
      role: user.role,
      // The password generation this token belongs to: a change or reset raises it, and older tokens are refused (ADR 0041).
      tv: user.tokenVersion ?? 0,
      ...(demo ? { demo: true } : {}),
    },
    secret,
    {
      // Boundary cast: the TTL comes from untyped env config (e.g. '15m');
      // jsonwebtoken types want its own duration-string type.
      expiresIn: /** @type {import('jsonwebtoken').SignOptions['expiresIn']} */ (env.accessTokenTtl),
    },
  )
}

/**
 * @param {UserDoc} user
 * @returns {SerializedUser}
 */
export function serializeUser(user) {
  // issueSession always populates orgId before calling this, so when it's an
  // object it's the org document — the schema type only knows the ObjectId.
  const orgRef = /** @type {unknown} */ (user.orgId)
  const org = orgRef && typeof orgRef === 'object' ? /** @type {PopulatedOrg} */ (orgRef) : null
  return {
    id: user._id,
    name: user.name,
    email: user.email,
    role: user.role,
    avatarUrl: user.avatarUrl ?? null,
    org: org ? { id: org._id, name: org.name, plan: org.plan, currency: org.currency } : { id: user.orgId },
  }
}

/**
 * Issues a fresh access token + rotated refresh token, persists the new hash.
 *
 * Adds the new hash via an atomic $push (User.updateOne) rather than
 * `user.save()`. save() relies on Mongoose's version-key optimistic
 * concurrency check, which throws if the document changed since it was
 * fetched — exactly what happens when two requests race to refresh (or log
 * in) at nearly the same instant, e.g. two browser tabs loading together,
 * or React's StrictMode double-invoking an effect in development. $push
 * has no such conflict: both requests' new tokens land safely either way.
 * @param {UserDoc} user
 * @param {{ session?: import('mongoose').ClientSession, familyId?: string }} [options] session: store the token
 *   inside this transaction. familyId: the family a refresh continues; a login starts a new one.
 * @returns {Promise<Session>}
 */
export async function issueSession(user, { session, familyId } = {}) {
  const now = new Date()
  // Every write prunes first. A $pull and a $push on one array can't share an update, so these are two.
  await User.updateOne({ _id: user._id }, { $pull: { refreshTokens: expiredEntries(now) } }, { session })
  if (!familyId) await makeRoomForFamily(user._id, session)
  const rawRefresh = crypto.randomBytes(40).toString('hex')
  const entry = {
    hash: hashToken(rawRefresh),
    familyId: familyId ?? newFamilyId(),
    expiresAt: new Date(now.getTime() + ttlToMs(env.refreshTokenTtl)),
  }
  // Only while the password generation that was read is still current: a change or reset that committed since cleared every
  // refresh token and raised `tokenVersion`, and a token pushed now would be refreshed into the new version (ADR 0041).
  // A user from before versions has none, which is 0 (`$in: [0, null]` also matches a missing field).
  const version = user.tokenVersion ?? 0
  const pushed = await User.updateOne(
    { _id: user._id, tokenVersion: version === 0 ? { $in: [0, null] } : version },
    { $push: { refreshTokens: entry } },
    { session },
  )
  if (pushed.matchedCount !== 1) throw unauthorized('Invalid or expired session. Sign in again.')
  // Sign while orgId is still a raw ObjectId — populating first would make
  // `.toString()` below serialize the whole populated document instead.
  // One small read, only while DEMO_MODE is on: is this a demo organisation? The claim then follows the user into every
  // request (the guards and the stricter limits read it), and a refresh signs it again from here.
  const demo = env.demoMode && (await isDemoOrg(user.orgId, session))
  const accessToken = signAccessToken(user, demo)
  await user.populate('orgId', 'name plan currency')
  return { accessToken, rawRefresh, user: serializeUser(user) }
}

/**
 * @param {import('mongoose').Types.ObjectId} orgId
 * @param {import('mongoose').ClientSession | undefined} [session]
 * @returns {Promise<boolean>}
 */
export async function isDemoOrg(orgId, session) {
  const org = await Organization.findById(orgId)
    .select('+isDemo')
    .session(session ?? null)
    .lean()
  return org?.isDemo === true
}

/**
 * How long after its rotation a refresh token may still be presented as a concurrent refresh rather than a replay.
 * Two tabs share one cookie, and each refreshes when its access token expires; the second request carries the token
 * the first just rotated. Inside the window it gets a sibling token in the same family; after it, presenting a rotated
 * token is reuse and revokes the family. The cost: a token stolen and replayed within this window isn't caught
 * (docs/known-issues.md).
 */
export const REFRESH_REUSE_GRACE_MS = 10_000

/** Most refresh-token families (devices or logins) a user keeps; a login past it revokes the oldest. */
export const MAX_REFRESH_FAMILIES = 10

/** @returns {string} */
const newFamilyId = () => crypto.randomBytes(16).toString('hex')

/**
 * Expired stored tokens, as a query. The token's own expiresAt decides; entries stored before it existed fall back to
 * createdAt plus the TTL. `expiresAt: null` also matches a missing field.
 * @param {Date} now
 * @returns {Record<string, unknown>}
 */
export function expiredEntries(now) {
  const notBefore = new Date(now.getTime() - ttlToMs(env.refreshTokenTtl))
  return { $or: [{ expiresAt: { $lte: now } }, { expiresAt: null, createdAt: { $lte: notBefore } }] }
}

/**
 * The same rule as expiredEntries, for an entry already in memory.
 * @param {{ expiresAt?: Date | null, createdAt?: Date | null }} entry
 * @param {Date} now
 * @returns {boolean}
 */
export function isExpired(entry, now) {
  if (entry.expiresAt) return entry.expiresAt <= now
  return (entry.createdAt?.getTime() ?? 0) <= now.getTime() - ttlToMs(env.refreshTokenTtl)
}

/**
 * Before a login starts a new family: if the user already has MAX_REFRESH_FAMILIES, revokes the oldest ones (by when the
 * family started, not by its newest token) so the new one makes exactly that many. A refresh continues its family and
 * never comes here. Two logins at the same instant can both read the same count and overshoot by one; the next login
 * trims it.
 * @param {import('mongoose').Types.ObjectId} userId
 * @param {import('mongoose').ClientSession | undefined} session
 * @returns {Promise<void>}
 */
async function makeRoomForFamily(userId, session) {
  const stored = await User.findById(userId)
    .select('+refreshTokens')
    .session(session ?? null)
    .lean()
  const entries = stored?.refreshTokens ?? []
  /** @type {Map<string, number>} family id -> when its first token was issued */
  const started = new Map()
  for (const t of entries) {
    const id = familyOf(t, t.hash)
    started.set(id, Math.min(started.get(id) ?? Infinity, t.createdAt?.getTime() ?? 0))
  }
  const excess = started.size - (MAX_REFRESH_FAMILIES - 1)
  if (excess <= 0) return
  const doomed = new Set(
    [...started]
      .sort((a, b) => a[1] - b[1])
      .slice(0, excess)
      .map(([id]) => id),
  )
  // By hash as well as family id: an entry from before families existed has only a derived id.
  const hashes = entries.filter((t) => doomed.has(familyOf(t, t.hash))).map((t) => t.hash)
  await User.updateOne(
    { _id: userId },
    { $pull: { refreshTokens: { $or: [{ familyId: { $in: [...doomed] } }, { hash: { $in: hashes } }] } } },
    { session },
  )
}

/**
 * The family of a stored token. Tokens from before families existed get one derived from their hash, so concurrent
 * requests agree on it without a write; it's a hash of the hash, so it reveals nothing that logging it could leak.
 * @param {{ familyId?: string | null }} entry
 * @param {string} hash
 * @returns {string}
 */
export const familyOf = (entry, hash) => entry.familyId ?? hashToken(hash).slice(0, 32)

/**
 * @typedef {object} SecurityLog
 * @property {(obj: Record<string, unknown>, msg?: string) => void} warn
 */
