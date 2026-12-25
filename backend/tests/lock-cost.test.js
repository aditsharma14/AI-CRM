// What the write locks cost (plan 80, review of stage 2): 20 parallel saves by one user, and 20 parallel leads on one company.
// Every save must answer 2xx (no 5xx, none lost) and the p95 is written to MEASURE_FILE when it is set (evidence, not a gate on speed).
import { appendFileSync } from 'node:fs'

import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { Company, Lead } from '../src/models/CRM.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const N = Number(process.env.COST_N ?? 20)
const pct = (xs, p) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor(xs.length * p))]
const timed = async (fn) => {
  const t = performance.now()
  const res = await fn()
  return { res, ms: performance.now() - t }
}
function report(label, runs) {
  const ms = runs.map((r) => r.ms)
  const line = `${label}: n=${runs.length} statuses=${[...new Set(runs.map((r) => r.res.status))]} p50=${pct(ms, 0.5).toFixed(0)}ms p95=${pct(ms, 0.95).toFixed(0)}ms max=${Math.max(...ms).toFixed(0)}ms`
  if (process.env.MEASURE_FILE) appendFileSync(process.env.MEASURE_FILE, line + '\n')
}

describe('lock cost', () => {
  it.each(['owner', 'member'])(
    'parallel lead creates by one %s: all saved, none refused or failed',
    async (role) => {
      const ctx = await seedOrg('Cost')
      const runs = await Promise.all(
        Array.from({ length: N }, (_, i) =>
          timed(() =>
            request(app)
              .post(`${api}/leads`)
              .set(bearer(ctx.tokens[role]))
              .send({ name: `L${i}` }),
          ),
        ),
      )
      report(`one ${role}, ${N} lead creates`, runs)
      expect(runs.map((r) => r.res.status)).toEqual(Array(N).fill(201))
      expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(N)
    },
    120_000,
  )

  it('parallel leads on one company: all saved', async () => {
    const ctx = await seedOrg('Cost')
    const company = await Company.create({ orgId: ctx.org._id, name: 'Hot', ownerId: ctx.users.owner._id })
    const roles = ['owner', 'admin', 'manager', 'member']
    const runs = await Promise.all(
      Array.from({ length: N }, (_, i) =>
        timed(() =>
          request(app)
            .post(`${api}/leads`)
            .set(bearer(ctx.tokens[roles[i % 4]]))
            .send({ name: `H${i}`, companyId: String(company._id) }),
        ),
      ),
    )
    report(`${N} leads on one company (4 users)`, runs)
    expect(runs.map((r) => r.res.status)).toEqual(Array(N).fill(201))
    expect(await Lead.countDocuments({ companyId: company._id })).toBe(N)
  }, 120_000)
})
