// @ts-check
// Builds the OpenAPI 3.1 document from the code itself: the routers (src/routes/index.js), the Zod schema each route
// validates with (validate() tags its middleware), its permission (requirePermission() tags its) and whether it takes an
// Idempotency-Key. Nothing is written by hand, so the spec cannot drift from the routes; docs/openapi.json is the
// generated file and a test fails when it is stale. A schema Zod cannot express as JSON Schema (a transform, a preprocess)
// is NOT guessed: it is listed in `x-unrepresentable` and left unconstrained, so the fuzzer sends it anything.
import { z } from 'zod'

import { auth } from './middleware/auth.js'
import { mounts } from './routes/index.js'

/**
 * The document says which dialect once, at the top; a part does not repeat it.
 * @param {Record<string, unknown>} json
 * @returns {Record<string, unknown>}
 */
function withoutDialect(json) {
  const copy = { ...json }
  delete copy.$schema
  return copy
}

const ERROR_STATUSES = [400, 401, 403, 404, 409, 410, 413, 422, 429, 500, 502, 503]

/**
 * The properties of an object schema declared with the optional* helpers: `z.preprocess(emptyToUndefined, ...)`, which
 * accepts '' as "left blank". JSON Schema from the input side shows only the inner type, which would hide that '' is allowed.
 * @param {import('zod').ZodType} schema
 * @returns {string[]}
 */
function emptyAsOmitted(schema) {
  const shape = /** @type {Record<string, any>} */ (/** @type {any} */ (schema).shape ?? {})
  return Object.entries(shape)
    .filter(([, field]) => field._zod.def.type === 'pipe' && field._zod.def.in._zod.def.type === 'transform')
    .map(([name]) => name)
}

/**
 * @param {import('zod').ZodType} schema
 * @param {string} where For the unrepresentable list.
 * @param {{ where: string, reason: string }[]} unrepresentable
 * @returns {Record<string, unknown>}
 */
function toSchema(schema, where, unrepresentable) {
  const json = rawSchema(schema, where, unrepresentable)
  const properties = /** @type {Record<string, Record<string, unknown>> | undefined} */ (json.properties)
  if (properties) {
    for (const name of emptyAsOmitted(schema)) {
      if (properties[name]) properties[name] = { anyOf: [properties[name], { const: '' }] }
    }
  }
  return json
}

/**
 * @param {import('zod').ZodType} schema
 * @param {string} where
 * @param {{ where: string, reason: string }[]} unrepresentable
 * @returns {Record<string, unknown>}
 */
function rawSchema(schema, where, unrepresentable) {
  try {
    return withoutDialect(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'throw', target: 'draft-2020-12' }))
  } catch (err) {
    unrepresentable.push({ where, reason: err instanceof Error ? (err.message.split('\n')[0] ?? '') : String(err) })
    // The part is still described as far as it can be: the fields that ARE representable keep their types.
    return withoutDialect(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any', target: 'draft-2020-12' }))
  }
}

/**
 * @param {Record<string, any>} schema An object schema.
 * @param {'query' | 'path'} location
 * @returns {Record<string, unknown>[]}
 */
function parametersOf(schema, location) {
  const required = new Set(schema.required ?? [])
  return Object.entries(schema.properties ?? {}).map(([name, s]) => ({
    name,
    in: location,
    required: location === 'path' ? true : required.has(name),
    schema: s,
  }))
}

/** @returns {{ spec: Record<string, unknown>, unrepresentable: { where: string, reason: string }[] }} */
export function buildOpenApi() {
  /** @type {{ where: string, reason: string }[]} */
  const unrepresentable = []
  /** @type {Record<string, Record<string, unknown>>} */
  const paths = {}
  for (const [prefix, router] of mounts) {
    const secured = router.stack.some((layer) => !layer.route && layer.handle === auth)
    for (const layer of router.stack) {
      const route = layer.route
      if (!route) continue
      const path = `${prefix}${route.path === '/' ? '' : route.path}`.replace(/:(\w+)/g, '{$1}')
      for (const method of Object.keys(/** @type {any} */ (route).methods ?? {})) {
        const handlers = route.stack.map((l) => /** @type {any} */ (l.handle))
        const schemas = handlers.find((h) => h.schemas)?.schemas ?? {}
        const permission = handlers.find((h) => h.permission)?.permission
        const where = `${method.toUpperCase()} ${path}`
        /** @type {Record<string, any>} */
        const operation = {
          operationId: `${method}_${path.replace(/[^\w]+/g, '_').replace(/^_|_$/g, '')}`,
          parameters: [],
          responses: {},
        }
        if (schemas.params)
          operation.parameters.push(
            ...parametersOf(toSchema(schemas.params, `${where} params`, unrepresentable), 'path'),
          )
        else
          for (const m of path.matchAll(/\{(\w+)\}/g))
            operation.parameters.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } })
        if (schemas.query)
          operation.parameters.push(
            ...parametersOf(toSchema(schemas.query, `${where} query`, unrepresentable), 'query'),
          )
        if (handlers.some((h) => h.idempotent)) {
          operation.parameters.push({
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            schema: { type: 'string', minLength: 1, maxLength: 255 },
          })
        }
        if (schemas.body) {
          operation.requestBody = {
            required: true,
            content: { 'application/json': { schema: toSchema(schemas.body, `${where} body`, unrepresentable) } },
          }
        }
        if (secured) operation.security = [{ bearer: [] }]
        if (permission) operation['x-permission'] = `${permission.resource}:${permission.action}`
        operation.responses = {
          [method === 'post' ? '2XX' : '200']: {
            description: 'Success',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/Envelope' } } },
          },
          ...Object.fromEntries(
            ERROR_STATUSES.map((s) => [
              String(s),
              {
                description: 'Error',
                content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } },
              },
            ]),
          ),
        }
        ;(paths[path] ??= {})[method] = operation
      }
    }
  }
  const spec = {
    openapi: '3.1.0',
    info: {
      title: 'Nimbus CRM API',
      version: '1',
      description: 'Generated from the Zod schemas of the routes: `npm run openapi` in backend/. Do not edit.',
    },
    servers: [{ url: 'http://localhost:5000' }],
    paths: Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : 1))),
    components: {
      securitySchemes: { bearer: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Envelope: {
          type: 'object',
          required: ['success', 'data', 'error', 'meta'],
          properties: {
            success: { const: true },
            data: {},
            error: { type: 'null' },
            meta: { type: ['object', 'null'] },
          },
        },
        ErrorEnvelope: {
          type: 'object',
          required: ['success', 'data', 'error', 'meta'],
          properties: {
            success: { const: false },
            data: { type: 'null' },
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: { code: { type: 'string' }, message: { type: 'string' } },
            },
            meta: { type: 'null' },
          },
        },
      },
    },
    'x-unrepresentable': unrepresentable,
  }
  return { spec, unrepresentable }
}
