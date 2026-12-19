// @ts-check
// RBAC permission check (requirePermission) and schema-validation middleware factory.
import { badRequest, forbidden, zodIssuesMessage } from '../utils/http.js'
import { hasPermission } from '../utils/permissions.js'

/**
 * @param {import('../utils/permissions.js').PermissionResource} resource
 * @param {import('../utils/permissions.js').PermissionAction} action
 * @returns {import("express").RequestHandler}
 */
export function requirePermission(resource, action) {
  /** @type {import('express').RequestHandler} */
  const check = (req, res, next) => {
    if (!req.user || !hasPermission(req.user.role, resource, action)) {
      return next(forbidden(`Your role cannot ${action} ${resource}.`))
    }
    next()
  }
  // Read by the OpenAPI generator (src/openapi.js), so the spec says who may call what.
  return Object.assign(check, { permission: { resource, action } })
}

/**
 * validate({ body, query, params }) — each key is an optional Zod schema.
 * @param {{ body?: import('zod').ZodType, query?: import('zod').ZodType, params?: import('zod').ZodType }} schemas
 * @returns {import("express").RequestHandler}
 */
export function validate(schemas) {
  /** @type {import('express').RequestHandler} */
  const check = (req, res, next) => {
    for (const key of /** @type {const} */ (['body', 'query', 'params'])) {
      const schema = schemas[key]
      if (!schema) continue
      const result = schema.safeParse(req[key])
      if (!result.success) {
        return next(badRequest(zodIssuesMessage(result.error.issues), 'VALIDATION_ERROR'))
      }
      // Express 5's req.query is a prototype getter that re-parses the URL
      // on every read (never caches), so a plain assignment either throws or
      // silently vanishes. Shadowing it with an own, writable property is the
      // documented way to make a coerced/defaulted query object stick.
      if (key === 'query') {
        Object.defineProperty(req, 'query', {
          value: result.data,
          writable: true,
          configurable: true,
          enumerable: true,
        })
      } else {
        req[key] = result.data
      }
    }
    next()
  }
  // Read by the OpenAPI generator (src/openapi.js): the schemas ARE the spec.
  return Object.assign(check, { schemas })
}

/**
 * A route parameter as a string. Express's types allow a list; a path parameter never is one, and validate() has
 * already checked its shape, so this only narrows the type.
 * @param {import('express').Request} req
 * @param {string} name
 * @returns {string}
 */
export function param(req, name) {
  const value = req.params[name]
  if (typeof value !== 'string') throw badRequest(`${name}: is required`, 'VALIDATION_ERROR')
  return value
}

/**
 * The query after validate() replaced it with the parsed, defaulted object. Express types it as the raw string map, so
 * the caller states what its schema produced (the service's own type is the one that is inferred here).
 * @template T
 * @param {import('express').Request} req
 * @returns {T}
 */
export function validatedQuery(req) {
  return /** @type {T} */ (/** @type {unknown} */ (req.query))
}
