// @ts-check
// Express app assembly: global middleware, route mounting, error handler.
import cookieParser from 'cookie-parser'
import cors from 'cors'
import express from 'express'
import helmet from 'helmet'

import { env } from './config/index.js'
import { validContentType } from './middleware/contentType.js'
import { errorHandler, notFoundHandler } from './middleware/errorHandler.js'
import { httpMetrics, requestLogger } from './middleware/observability.js'
import { apiRateLimiter } from './middleware/rateLimit.js'
import { mounts } from './routes/index.js'
import { assertReady } from './services/readinessService.js'
import { apiResponse, asyncHandler } from './utils/http.js'

const app = express()
// Without it, behind compose's nginx every visitor has nginx's IP and shares one rate-limit bucket.
app.set('trust proxy', env.trustProxy)

// First, so every request gets an id and a log line, even one that fails in body parsing.
app.use(requestLogger)
app.use(httpMetrics)
app.use(helmet())
app.use(cors({ origin: env.clientOrigin, credentials: true }))
// Before body parsing, so its errors carry it too: sessions and tenant data must never be kept by a CDN or browser.
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
})
app.use(validContentType)
app.use(express.json())
app.use(cookieParser())

// /health is the container check; /api/v1/health answers through the same-origin /api proxy (scripts/smoke.mjs) and
// reports the commit the image was built from (GIT_COMMIT). Both sit ahead of the rate limiter.
app.get('/health', (req, res) => res.json({ success: true, data: { status: 'ok' } }))
// /ready also pings MongoDB (compose waits for it); a down database is a 503 in the usual envelope.
app.get(
  '/ready',
  asyncHandler(async (req, res) => {
    await assertReady()
    apiResponse(res, { status: 'ready' })
  }),
)
app.get('/api/v1/health', (req, res) => apiResponse(res, { status: 'ok', commit: process.env.GIT_COMMIT || 'dev' }))

app.use('/api', apiRateLimiter)

// Public: what the frontend may offer before anyone signs in (e.g. no "Forgot password?" without email).
app.get('/api/v1/config', (req, res) => apiResponse(res, { emailEnabled: env.emailEnabled, aiEnabled: env.aiEnabled }))

for (const [path, router] of mounts) app.use(path, router)

app.use(notFoundHandler)
app.use(errorHandler)

export default app
