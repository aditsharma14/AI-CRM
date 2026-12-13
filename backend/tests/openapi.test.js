// The OpenAPI document is generated from the routes (src/openapi.js), checked in as docs/openapi.json, and kept true here:
// it is not stale, every router app.js mounts is in the generator's list, every operation says what a failure looks like,
// and the parts Zod cannot express are the ones we know about.
import { readFileSync } from 'node:fs'

import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { buildOpenApi } from '../src/openapi.js'
import { mounts } from '../src/routes/index.js'

const { spec, unrepresentable } = buildOpenApi()

describe('OpenAPI document', () => {
  it('docs/openapi.json is what the routes generate (run `npm run openapi` in backend/ after a route or schema change)', () => {
    const onDisk = JSON.parse(readFileSync(new URL('../../docs/openapi.json', import.meta.url), 'utf8'))
    expect(onDisk).toEqual(JSON.parse(JSON.stringify(spec)))
  })

  it('has every router app.js mounts under /api/v1, and nothing else is mounted there', () => {
    const mounted = app.router.stack
      .filter((layer) => /** @type {any} */ (layer.handle).stack && layer.name === 'router')
      .map((layer) => layer.handle)
    expect(mounted).toHaveLength(mounts.length)
    for (const [, router] of mounts) expect(mounted).toContain(router)
  })

  it('every operation has its path parameters, an envelope success and an envelope error', () => {
    for (const [path, ops] of Object.entries(spec.paths)) {
      for (const [method, op] of Object.entries(ops)) {
        const named = [...path.matchAll(/\{(\w+)\}/g)].map((m) => m[1])
        const declared = op.parameters.filter((p) => p.in === 'path').map((p) => p.name)
        expect(declared.sort(), `${method} ${path}`).toEqual(named.sort())
        expect(op.responses['400'].content['application/json'].schema.$ref).toBe('#/components/schemas/ErrorEnvelope')
        expect(JSON.stringify(op.responses)).toContain('#/components/schemas/Envelope')
      }
    }
  })

  it('an operation behind auth says so, and a public one does not (auth routes)', () => {
    expect(spec.paths['/api/v1/leads'].get.security).toEqual([{ bearer: [] }])
    expect(spec.paths['/api/v1/auth/login'].post.security).toBeUndefined()
    expect(spec.paths['/api/v1/leads'].get['x-permission']).toBe('crm:read')
  })

  it('an Idempotency-Key is documented on the operations that take one', () => {
    expect(spec.paths['/api/v1/leads'].post.parameters.some((p) => p.name === 'Idempotency-Key')).toBe(true)
    expect(spec.paths['/api/v1/leads'].get.parameters.some((p) => p.name === 'Idempotency-Key')).toBe(false)
  })

  it('an optional field that accepts "" (left blank) says so, so the fuzzer sends it', () => {
    const phone = spec.paths['/api/v1/leads'].post.requestBody.content['application/json'].schema.properties.phone
    expect(phone.anyOf).toContainEqual({ const: '' })
  })

  it('the schemas Zod cannot express are listed, and only these', () => {
    expect(unrepresentable.map((u) => u.where)).toEqual([
      'POST /api/v1/activities body',
      'PATCH /api/v1/activities/{id} body',
    ])
    expect(spec['x-unrepresentable']).toEqual(unrepresentable)
  })
})
