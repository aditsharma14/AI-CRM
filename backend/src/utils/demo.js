// @ts-check
// DEMO_MODE helpers (ADR 0032). A demo actor is a user whose token says so AND the server is in demo mode, so turning
// DEMO_MODE off lifts every restriction at once, even for tokens issued while it was on.
import { env } from '../config/index.js'
import { demoReadOnly } from './http.js'

/**
 * @param {{ demo?: boolean } | undefined | null} actor
 * @returns {boolean}
 */
export const isDemoActor = (actor) => env.demoMode && actor?.demo === true

/**
 * Throws 403 DEMO_READ_ONLY for a demo actor.
 * @param {{ demo?: boolean } | undefined | null} actor
 * @param {string} what Short phrase for the message: "Importing more than 500 rows".
 * @returns {void}
 * @throws {import('./http.js').AppError} 403 DEMO_READ_ONLY
 */
export function assertNotDemo(actor, what) {
  if (isDemoActor(actor)) throw demoReadOnly(what)
}
