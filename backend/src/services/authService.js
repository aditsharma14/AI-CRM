// @ts-check
// Credential checks, token issuance/rotation, password reset tokens.
import crypto from 'node:crypto'

import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import Organization from '../models/Organization.js'
import User from '../models/User.js'
import { ttlToMs } from '../utils/duration.js'
import { badRequest, unauthorized } from '../utils/http.js'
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
 * @returns {string}
 */
function signAccessToken(user) {
  // Boundary cast: config/index.js refuses to boot without JWT_ACCESS_SECRET,
  // but that check lives in unchecked JS, so its type is still string | undefined.
  const secret = /** @type {string} */ (env.jwtAccessSecret)
  return jwt.sign({ sub: user._id.toString(), orgId: user.orgId.toString(), role: user.role }, secret, {
    // Boundary cast: the TTL comes from untyped env config (e.g. '15m');
    // jsonwebtoken types want its own duration-string type.
    expiresIn: /** @type {import('jsonwebtoken').SignOptions['expiresIn']} */ (env.accessTokenTtl),
  })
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
async function issueSession(user, { session, familyId = newFamilyId() } = {}) {
  const rawRefresh = crypto.randomBytes(40).toString('hex')
  await User.updateOne(
    { _id: user._id },
    { $push: { refreshTokens: { hash: hashToken(rawRefresh), familyId } } },
    { session },
  )
  // Sign while orgId is still a raw ObjectId — populating first would make
  // `.toString()` below serialize the whole populated document instead.
  const accessToken = signAccessToken(user)
  await user.populate('orgId', 'name plan currency')
  return { accessToken, rawRefresh, user: serializeUser(user) }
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
    const org = /** @type {OrgDoc} */ ((await Organization.create([{ name: orgName }], { session }))[0])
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
 * @param {import('../schemas/auth.js').LoginInput} input
 * @returns {Promise<Session>}
 * @throws {import('../utils/http.js').AppError} 401 INVALID_CREDENTIALS
 */
export async function login({ email, password }) {
  const user = await User.findOne({ email }).select('+password +refreshTokens')
  if (!user || !(await user.comparePassword(password))) {
    throw unauthorized('Invalid email or password.', 'INVALID_CREDENTIALS')
  }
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

/** @returns {string} */
const newFamilyId = () => crypto.randomBytes(16).toString('hex')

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
  const notBefore = new Date(now.getTime() - ttlToMs(env.refreshTokenTtl))

  // Atomic: only the request that flips this live token to rotated wins it (see issueSession above for why it's not
  // save()). It returns the document as it was, which carries the entry's family.
  const winner = await User.findOneAndUpdate(
    { refreshTokens: { $elemMatch: { hash, rotatedAt: null, createdAt: { $gt: notBefore } } } },
    { $set: { 'refreshTokens.$.rotatedAt': now } },
  ).select('+refreshTokens')
  if (winner) {
    const entry = winner.refreshTokens.find((t) => t.hash === hash)
    const familyId = familyOf(entry ?? {}, hash)
    // Expired entries go; a token from before families gets its family written. Two updates: one array can't take
    // a $pull and a positional $set at once.
    await User.updateOne({ _id: winner._id }, { $pull: { refreshTokens: { createdAt: { $lte: notBefore } } } })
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
  if (!holder || !entry || entry.createdAt <= notBefore) throw unauthorized('Invalid or expired refresh token.')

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
