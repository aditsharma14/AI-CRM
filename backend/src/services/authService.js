// @ts-check
// Credential checks, token issuance/rotation, password reset tokens.
import crypto from 'node:crypto'

import bcrypt from 'bcrypt'
import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { ttlToMs } from '../utils/duration.js'
import { badRequest, unauthorized } from '../utils/http.js'
import { hashToken } from '../utils/tokens.js'
import { recordLoginSuccess, reserveLoginAttempt } from './loginThrottleService.js'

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
    { sub: user._id.toString(), orgId: user.orgId.toString(), role: user.role, ...(demo ? { demo: true } : {}) },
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
function serializeUser(user) {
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
async function issueSession(user, { session, familyId } = {}) {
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
  await User.updateOne({ _id: user._id }, { $push: { refreshTokens: entry } }, { session })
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
async function isDemoOrg(orgId, session) {
  const org = await Organization.findById(orgId)
    .select('+isDemo')
    .session(session ?? null)
    .lean()
  return org?.isDemo === true
}

/**
 * @param {import('../schemas/auth.js').RegisterOrgInput} input
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 400 EMAIL_TAKEN
 */
export async function registerOrg({ orgName, name, email, password }) {
  const existing = await User.findOne({ email })
  if (existing) throw badRequest('An account with this email already exists.', 'EMAIL_TAKEN')

  // The org, its owner, the org's ownerId and the first session commit together, so a failure
  // partway never leaves an org without an owner.
  return Organization.db.transaction(async (session) => {
    // Array form: it's the only way Model.create takes a session.
    // Boundary casts: create([one doc]) resolves to exactly that one document, but tsc only sees the
    // array overload's loosely typed, possibly-undefined element (as in crudService.create).
    const org = /** @type {OrgDoc} */ (
      (await Organization.create([{ name: orgName, stageTotalsReady: true }], { session }))[0]
    )
    const user = /** @type {UserDoc} */ (
      (
        await User.create([{ orgId: org._id, name, email, password, role: 'owner', isEmailVerified: true }], {
          session,
        })
      )[0]
    )
    org.ownerId = user._id
    await org.save({ session })
    return issueSession(user, { session })
  })
}

/**
 * A bcrypt hash of a random string nobody knows, at the cost User.js uses. login() compares against it when the email
 * is unknown, so that case costs a bcrypt compare too and response time doesn't reveal registered emails.
 */
export const DUMMY_PASSWORD_HASH = '$2b$10$Y/Ru9f0yBHplJ09AKv7rAuMyh3Cw.6kO7t6MV7xTxg5RXbF7ms5sC'

/**
 * @param {import('../schemas/auth.js').LoginInput} input
 * @param {{ ip: string }} client Where the request came from, for the throttle.
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 401 INVALID_CREDENTIALS, 429 LOGIN_RATE_LIMITED
 */
export async function login({ email, password }, { ip }) {
  // Counted before bcrypt runs, so a blocked request costs nothing and parallel guesses can't slip past a check.
  await reserveLoginAttempt({ email, ip })
  const user = await User.findOne({ email }).select('+password +refreshTokens')
  // Unknown email: still one bcrypt compare, so the response time is the same as for a wrong password.
  const ok = user ? await user.comparePassword(password) : (await bcrypt.compare(password, DUMMY_PASSWORD_HASH), false)
  // One message for both, so the answer doesn't reveal which emails are registered.
  if (!user || !ok) throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS')
  await recordLoginSuccess({ email, ip })
  return issueSession(user)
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
function expiredEntries(now) {
  const notBefore = new Date(now.getTime() - ttlToMs(env.refreshTokenTtl))
  return { $or: [{ expiresAt: { $lte: now } }, { expiresAt: null, createdAt: { $lte: notBefore } }] }
}

/**
 * The same rule as expiredEntries, for an entry already in memory.
 * @param {{ expiresAt?: Date | null, createdAt?: Date | null }} entry
 * @param {Date} now
 * @returns {boolean}
 */
function isExpired(entry, now) {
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
const familyOf = (entry, hash) => entry.familyId ?? hashToken(hash).slice(0, 32)

/**
 * @typedef {object} SecurityLog
 * @property {(obj: Record<string, unknown>, msg?: string) => void} warn
 */

/**
 * Rotates a refresh token. A live token is marked rotated and replaced by the next one in its family. A rotated token
 * inside the grace window gets a sibling (two tabs); after it, the whole family is revoked and a security event logged.
 * @param {string | undefined} rawRefreshToken From the httpOnly cookie, if any.
 * @param {SecurityLog} log req.log
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 401
 */
export async function refresh(rawRefreshToken, log) {
  if (!rawRefreshToken) throw unauthorized('Missing refresh token.')
  const hash = hashToken(rawRefreshToken)
  const now = new Date()

  // Atomic: only the request that flips this live token to rotated wins it (see issueSession above for why it's not
  // save()). It returns the document as it was, which carries the entry's family. Live = not rotated and not expired.
  const winner = await User.findOneAndUpdate(
    { refreshTokens: { $elemMatch: { hash, rotatedAt: null, $nor: [expiredEntries(now)] } } },
    { $set: { 'refreshTokens.$.rotatedAt': now } },
  ).select('+refreshTokens')
  if (winner) {
    const entry = winner.refreshTokens.find((t) => t.hash === hash)
    const familyId = familyOf(entry ?? {}, hash)
    // A token from before families gets its family written; issueSession prunes the expired ones.
    if (!entry?.familyId) {
      await User.updateOne(
        { _id: winner._id, 'refreshTokens.hash': hash },
        { $set: { 'refreshTokens.$.familyId': familyId } },
      )
    }
    return issueSession(winner, { familyId })
  }

  const holder = await User.findOne({ 'refreshTokens.hash': hash }).select('+refreshTokens')
  const entry = holder?.refreshTokens.find((t) => t.hash === hash)
  // Unknown, revoked or expired: refused, and nothing else changes.
  if (!holder || !entry || isExpired(entry, now)) throw unauthorized('Invalid or expired refresh token.')

  // Not live and not expired, so rotated.
  const familyId = familyOf(entry, hash)
  if (now.getTime() - (entry.rotatedAt?.getTime() ?? 0) <= REFRESH_REUSE_GRACE_MS) {
    return issueSession(holder, { familyId })
  }

  const before = await User.findOneAndUpdate(
    { _id: holder._id },
    { $pull: { refreshTokens: { $or: [{ familyId }, { hash }] } } },
  ).select('+refreshTokens')
  log.warn(
    {
      event: 'refresh_token_reuse',
      userId: String(holder._id),
      orgId: String(holder.orgId),
      familyId,
      revoked: before?.refreshTokens.filter((t) => t.familyId === familyId || t.hash === hash).length ?? 0,
    },
    'refresh token reused after rotation: family revoked',
  )
  throw unauthorized('Invalid or expired refresh token.')
}

/**
 * Ends the session: revokes the token's whole family, rotated tokens included. Other devices keep theirs.
 * @param {string | undefined} rawRefreshToken From the httpOnly cookie, if any.
 * @returns {Promise<void>}
 */
export async function logout(rawRefreshToken) {
  if (!rawRefreshToken) return
  const hash = hashToken(rawRefreshToken)
  const holder = await User.findOne({ 'refreshTokens.hash': hash }).select('+refreshTokens')
  const entry = holder?.refreshTokens.find((t) => t.hash === hash)
  if (!holder || !entry) return
  await User.updateOne(
    { _id: holder._id },
    { $pull: { refreshTokens: { $or: [{ familyId: familyOf(entry, hash) }, { hash }] } } },
  )
}

/**
 * @param {import('../schemas/auth.js').AcceptInviteInput} input
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_INVITE | EMAIL_TAKEN
 */
export async function acceptInvite({ token, name, password }) {
  const hash = hashToken(token)
  const org = await Organization.findOne({ 'inviteTokens.tokenHash': hash }).select('+inviteTokens')
  const invite = org?.inviteTokens.find((t) => t.tokenHash === hash)
  if (!org || !invite || invite.expiresAt < new Date()) {
    throw badRequest('This invite is invalid or has expired.', 'INVALID_INVITE')
  }

  const existing = await User.findOne({ email: invite.email })
  if (existing) throw badRequest('An account with this email already exists.', 'EMAIL_TAKEN')

  // Consuming the invite, creating the user and the first session commit together. The invite is
  // consumed by a conditional $pull, so of two parallel accepts only one can match it; the other
  // (retried after the write conflict) finds it gone.
  return Organization.db.transaction(async (session) => {
    const consumed = await Organization.updateOne(
      { _id: org._id, 'inviteTokens.tokenHash': hash },
      { $pull: { inviteTokens: { tokenHash: hash } } },
      { session },
    )
    if (consumed.modifiedCount !== 1) throw badRequest('This invite is invalid or has expired.', 'INVALID_INVITE')
    // Boundary cast, as in registerOrg.
    const user = /** @type {UserDoc} */ (
      (
        await User.create(
          [{ orgId: org._id, name, email: invite.email, password, role: invite.role, isEmailVerified: true }],
          { session },
        )
      )[0]
    )
    return issueSession(user, { session })
  })
}

/**
 * @param {string} email
 * @returns {Promise<void>} Resolves the same whether or not the email exists.
 */
export async function forgotPassword(email) {
  const user = await User.findOne({ email })
  if (!user) return // never reveal whether an email is registered
  // A demo account's password stays what the README says: no token, nothing logged, and the answer looks the same.
  if (env.demoMode && (await isDemoOrg(user.orgId))) return

  const rawToken = crypto.randomBytes(32).toString('hex')
  user.passwordResetTokenHash = hashToken(rawToken)
  user.passwordResetExpires = new Date(Date.now() + 15 * 60 * 1000)
  await user.save()

  // No transactional email provider is wired up yet — logging the link is
  // the dev-mode stand-in until one is (S2.6). Never in production: logs
  // are kept and shipped, and this line holds a live token.
  if (env.nodeEnv !== 'production') {
    console.log(`[authService] Password reset link for ${email}: /reset-password?token=${rawToken}`)
  }
}

/**
 * @param {import('../schemas/auth.js').ResetPasswordInput} input
 * @returns {Promise<void>}
 * @throws {import('../utils/http.js').AppError} 400 INVALID_RESET_TOKEN
 */
export async function resetPassword({ token, password }) {
  const hash = hashToken(token)
  const user = await User.findOne({
    passwordResetTokenHash: hash,
    passwordResetExpires: { $gt: new Date() },
  }).select('+passwordResetTokenHash +passwordResetExpires +refreshTokens')

  if (!user) throw badRequest('This reset link is invalid or has expired.', 'INVALID_RESET_TOKEN')

  user.password = password
  user.passwordResetTokenHash = undefined
  user.passwordResetExpires = undefined
  user.set('refreshTokens', []) // force re-login on every device
  await user.save()
}
