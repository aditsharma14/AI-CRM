// RBAC permission check (requirePermission) and schema-validation middleware factory.
import { badRequest, forbidden, zodIssuesMessage } from '../utils/http.js'
import { hasPermission } from '../utils/permissions.js'

export function requirePermission(resource, action) {
  const check = (req, res, next) => {
    if (!hasPermission(req.user.role, resource, action)) {
      return next(forbidden(`Your role cannot ${action} ${resource}.`))
    }
    next()
  }
  // Read by the OpenAPI generator (src/openapi.js), so the spec says who may call what.
  return Object.assign(check, { permission: { resource, action } })
}

/** validate({ body, query, params }) — each key is an optional Zod schema. */
export function validate(schemas) {
  const check = (req, res, next) => {
    for (const key of ['body', 'query', 'params']) {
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
