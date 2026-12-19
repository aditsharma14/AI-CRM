// @ts-check
// Readiness: can this process serve a request? It can when MongoDB answers a ping. /health stays the liveness check (a
// Mongo outage must not make an orchestrator restart a healthy process), /ready is what compose waits for.
import mongoose from 'mongoose'

import { AppError } from '../utils/http.js'

const PING_TIMEOUT_MS = 2000
const RETRY_AFTER_SECONDS = 5

const notReady = () =>
  new AppError(503, 'SERVICE_UNAVAILABLE', 'The service is not ready to take requests.', RETRY_AFTER_SECONDS)

/**
 * @returns {Promise<void>}
 * @throws {AppError} 503 SERVICE_UNAVAILABLE when the connection is down or the ping fails or is too slow
 */
export async function assertReady() {
  if (mongoose.connection.readyState !== 1) throw notReady()
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer
  try {
    await Promise.race([
      mongoose.connection.getClient().db('admin').command({ ping: 1 }),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('ping timed out')), PING_TIMEOUT_MS)
      }),
    ])
  } catch {
    // The driver's message can name the host; the caller only learns "not ready".
    throw notReady()
  } finally {
    clearTimeout(timer)
  }
}
