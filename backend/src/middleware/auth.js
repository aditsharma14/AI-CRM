// @ts-check
// Verifies the access-token JWT and attaches req.user.
import jwt from 'jsonwebtoken'

import { env } from '../config/index.js'
import { tagOrg } from '../telemetry/tracing.js'
import { unauthorized } from '../utils/http.js'
import { ROLES } from '../utils/permissions.js'

/** @type {import('express').RequestHandler} */
export function auth(req, res, next) {
  const header = req.headers.authorization
  const token = header?.startsWith('Bearer ') ? header.slice(7) : null
  if (!token) return next(unauthorized('Missing access token.'))

  try {
    // No DB lookup — the whole point of a JWT is that this stays stateless
    // and horizontally scalable.
    const payload =
      /** @type {import('jsonwebtoken').JwtPayload & { orgId: string, role: import('../types/index.js').Role, demo?: boolean }} */ (
        jwt.verify(token, env.jwtAccessSecret)
      )
    // A token we signed always has all three. One that lacks a claim is refused: running it as a user with no org would
    // leave every orgId-scoped query without its scope (CLAUDE.md §4).
    const { sub, orgId, role } = payload
    if (typeof sub !== 'string' || !sub || typeof orgId !== 'string' || !orgId || !ROLES.includes(role)) {
      return next(unauthorized('Invalid or expired access token.'))
    }
    req.user = {
      id: sub,
      orgId,
      role,
      ...(payload.demo === true ? { demo: true } : {}),
    }
    tagOrg(orgId)
    next()
  } catch {
    next(unauthorized('Invalid or expired access token.'))
  }
}

/**
 * The signed-in user of a request that went through `auth`. A route behind it always has one; a route that forgot the
 * middleware gets a 401 here and not a crash on `undefined.orgId`.
 * @param {import('express').Request} req
 * @returns {import('../types/index.js').AuthUser}
 */
export function actorOf(req) {
  if (!req.user) throw unauthorized('Missing access token.')
  return req.user
}
