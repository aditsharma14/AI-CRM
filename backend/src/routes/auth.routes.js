// @ts-check
// Register org, login, refresh, logout, accept invite, password reset.
import { Router } from 'express'

import { env } from '../config/index.js'
import { validate } from '../middleware/guards.js'
import {
  acceptInvite,
  forgotPassword,
  login,
  registerOrg,
  resendVerification,
  resetPassword,
  verifyEmail,
} from '../schemas/auth.js'
import * as authEmail from '../services/authEmailService.js'
import * as authService from '../services/authService.js'
import { demoLoginHints } from '../services/demoAccountsService.js'
import { reserveResend, reserveVerify } from '../services/mailThrottleService.js'
import { ttlToMs } from '../utils/duration.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()

const REFRESH_COOKIE = 'refreshToken'
const REFRESH_COOKIE_PATH = '/api/v1/auth'

/**
 * Read per response, so the lifetime always matches REFRESH_TOKEN_TTL (validated at boot in config).
 * @returns {import('express').CookieOptions}
 */
const cookieOptions = () => ({
  httpOnly: true,
  secure: env.nodeEnv === 'production',
  sameSite: /** @type {const} */ ('strict'),
  path: REFRESH_COOKIE_PATH,
  maxAge: ttlToMs(env.refreshTokenTtl),
})

/**
 * @param {import('express').Response} res
 * @param {{ accessToken: string, rawRefresh: string, user: unknown }} session
 * @returns {import("express").Response}
 */
function sendSession(res, { accessToken, rawRefresh, user }) {
  res.cookie(REFRESH_COOKIE, rawRefresh, cookieOptions())
  return apiResponse(res, { accessToken, user })
}

// The demo login page's "Try as" buttons (ADR 0032). Public, and `enabled: false` unless DEMO_MODE is on.
router.get('/demo', (req, res) => apiResponse(res, demoLoginHints()))

router.post(
  '/register-org',
  validate({ body: registerOrg }),
  asyncHandler(async (req, res) => {
    const result = await authService.registerOrg(req.body)
    // With email on there is no session yet: 202, and the owner confirms the address from the mail.
    if ('verificationRequired' in result) return apiResponse(res, result, null, 202)
    return sendSession(res, result)
  }),
)

router.post(
  '/verify-email',
  validate({ body: verifyEmail }),
  asyncHandler(async (req, res) => {
    await reserveVerify({ ip: req.ip ?? 'unknown' })
    await authEmail.verifyEmail(req.body.token, req.body.password)
    apiResponse(res, null)
  }),
)

router.post(
  '/resend-verification',
  validate({ body: resendVerification }),
  asyncHandler(async (req, res) => {
    await reserveResend({ email: req.body.email, ip: req.ip ?? 'unknown' })
    await authEmail.resendVerification(req.body.email)
    apiResponse(res, null)
  }),
)

router.post(
  '/login',
  validate({ body: login }),
  asyncHandler(async (req, res) => {
    sendSession(res, await authService.login(req.body, { ip: req.ip ?? 'unknown' }))
  }),
)

router.post(
  '/refresh',
  asyncHandler(async (req, res) => {
    sendSession(res, await authService.refresh(req.cookies[REFRESH_COOKIE], req.log))
  }),
)

router.post(
  '/logout',
  asyncHandler(async (req, res) => {
    await authService.logout(req.cookies[REFRESH_COOKIE])
    res.clearCookie(REFRESH_COOKIE, { path: REFRESH_COOKIE_PATH })
    apiResponse(res, null)
  }),
)

router.post(
  '/accept-invite',
  validate({ body: acceptInvite }),
  asyncHandler(async (req, res) => {
    sendSession(res, await authService.acceptInvite(req.body))
  }),
)

router.post(
  '/forgot-password',
  validate({ body: forgotPassword }),
  asyncHandler(async (req, res) => {
    await authService.forgotPassword(req.body.email)
    apiResponse(res, null)
  }),
)

router.post(
  '/reset-password',
  validate({ body: resetPassword }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await authService.resetPassword(req.body))
  }),
)

export default router
