// @ts-check
// Route guards for DEMO_MODE (ADR 0032): `blockInDemo('Changing a password')` answers a demo visitor with 403
// DEMO_READ_ONLY and lets everyone else through. Put it after `auth`, before the handler.
import { assertNotDemo } from '../utils/demo.js'

/**
 * @param {string} what What is turned off, as a short phrase.
 * @returns {import('express').RequestHandler}
 */
export function blockInDemo(what) {
  return (req, _res, next) => {
    try {
      assertNotDemo(req.user, what)
      next()
    } catch (err) {
      next(err)
    }
  }
}

/**
 * For a whole router of mutations (reads stay on): everything but GET, HEAD and OPTIONS is blocked for a demo visitor.
 * @param {string} what
 * @returns {import('express').RequestHandler}
 */
export function blockWritesInDemo(what) {
  const block = blockInDemo(what)
  return (req, res, next) => (['GET', 'HEAD', 'OPTIONS'].includes(req.method) ? next() : block(req, res, next))
}
