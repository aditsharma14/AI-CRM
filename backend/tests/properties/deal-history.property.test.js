// Random deal histories: create, edit, move, convert, delete, currency change, a lead import then convert, and two writes
// at once. After each history the counters, the board and the dashboard must equal the deals themselves, summed from each
// deal's decimal `value` (not from the counters' own inputs). Every history has its own seed, printed, so one can be replayed.
//   DEAL_HISTORIES   how many histories (default 25: short in CI; the saved run of 3,000 is docs/evidence/plan80/deal-histories-*.txt)
//   DEAL_HISTORY_FROM, DEAL_HISTORY_SEED   the first history's index (to run in parts) and the base seed
//   DEAL_HISTORY_LOG   a file to append one line per history to (index, seed, steps): the test runner hides console output
// Replay one: DEAL_HISTORY_FROM=<index> DEAL_HISTORIES=1 npx vitest run tests/properties/deal-history.property.test.js
import { appendFileSync } from 'node:fs'

import request from 'supertest'
import { describe, expect, it } from 'vitest'

import app from '../../src/app.js'
import Deal from '../../src/models/Deal.js'
import DealStageTotal from '../../src/models/DealStageTotal.js'
import Organization from '../../src/models/Organization.js'
import { drain } from '../../src/services/importService.js'
import { minorOrZero } from '../../src/utils/money.js'
import { bearer, makeRecord, seedOrg } from '../helpers.js'

const COUNT = Number(process.env.DEAL_HISTORIES ?? 25)
const FROM = Number(process.env.DEAL_HISTORY_FROM ?? 0)
const BASE_SEED = Number(process.env.DEAL_HISTORY_SEED ?? 20261225)
const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'demo', label: 'Demo', order: 1 },
  { key: 'won', label: 'Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Lost', order: 3, closes: 'lost' },
]
const KEYS = STAGES.map((s) => s.key)
const CURRENCIES = ['USD', 'INR', 'EUR']
const VALUES = [0, 0.1, 0.2, 0.07, 1.15, 4.35, 12.34, 99.99, 679518137.93, 10_000_000_000]

const prng = (seed) => {
  let s = seed >>> 0
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296
}

/** What the deals say, from their decimal values: `stage|currency` to { count, minor, open }. */
async function truth(orgId) {
  const rows = new Map()
  for (const d of await Deal.collection.find({ orgId }).toArray()) {
    const k = `${d.stageKey}|${d.currency}`
    const r = rows.get(k) ?? { count: 0, minor: 0, openMinor: 0 }
    r.count += 1
    r.minor += minorOrZero(d.value)
    if (d.status === 'open') r.openMinor += minorOrZero(d.value)
    rows.set(k, r)
  }
  return rows
}
const show = (rows) => [...rows].map(([k, r]) => `${k}|${r.count}|${r.minor}`).sort()

async function history(index) {
  const seed = BASE_SEED + index
  const rnd = prng(seed)
  const pick = (list) => list[Math.floor(rnd() * list.length)]
  const ctx = await seedOrg(`History ${index}`)
  await Organization.updateOne(
    { _id: ctx.org._id },
    { pipelineStages: STAGES, stageTotalsReady: true, dealMoneyReady: true }, // as a registered org starts
  )
  const owner = bearer(ctx.tokens.owner)
  const api = (method, path, body) => request(app)[method](`/api/v1${path}`).set(owner).send(body)
  const log = []
  const ids = []
  const note = (what, res) => log.push(`${what} -> ${res?.status ?? ''}`)
  const ok = (res, what, allowed = [200, 201]) => {
    note(what, res)
    if (!allowed.includes(res.status))
      throw new Error(
        `history ${index} (seed ${seed}): ${what} answered ${res.status} ${JSON.stringify(res.body?.error)}`,
      )
    return res
  }
  const one = () => (ids.length ? pick(ids) : null)

  const actions = {
    async create() {
      const body = { title: 'D', value: pick(VALUES), currency: pick(CURRENCIES), stageKey: pick(KEYS) }
      ids.push(ok(await api('post', '/deals', body), `create ${JSON.stringify(body)}`).body.data._id)
    },
    async edit() {
      const id = one()
      if (id) ok(await api('patch', `/deals/${id}`, { value: pick(VALUES) }), `edit ${id}`)
    },
    async currency() {
      const id = one()
      if (id) ok(await api('patch', `/deals/${id}`, { currency: pick(CURRENCIES) }), `currency ${id}`)
    },
    async move() {
      const id = one()
      if (!id) return
      const fields = rnd() < 0.3 ? { fields: { value: pick(VALUES) } } : {}
      ok(await api('patch', `/deals/${id}/move-stage`, { stageKey: pick(KEYS), ...fields }), `move ${id}`)
    },
    async remove() {
      const id = one()
      if (!id) return
      ok(await api('delete', `/deals/${id}`), `delete ${id}`)
      ids.splice(ids.indexOf(id), 1)
    },
    async convert() {
      const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
      ids.push(ok(await api('post', `/leads/${lead._id}/convert`, {}), `convert ${lead._id}`).body.data._id)
    },
    // A lead import (apply, then the worker's drain), then one of the imported leads becomes a deal.
    async importThenConvert() {
      const tag = `H${index}x${log.length}`
      const csv = `Name,Email\n${tag} a,${tag.toLowerCase()}a@x.test\n${tag} b,${tag.toLowerCase()}b@x.test`
      const up = ok(
        await request(app)
          .post('/api/v1/imports?resource=lead&filename=h.csv')
          .set(owner)
          .set('Content-Type', 'text/csv')
          .send(csv),
        'import upload',
      )
      ok(
        await api('post', `/imports/${up.body.data._id}/apply`, { mapping: { name: 'Name', email: 'Email' } }),
        'import apply',
        [200, 201, 202],
      )
      await drain({ workerId: `h${index}` })
      const found = await api('get', `/leads?search=${encodeURIComponent(tag)}&limit=5`)
      const lead = found.body.data?.[0]
      if (lead)
        ids.push(ok(await api('post', `/leads/${lead._id}/convert`, {}), `convert imported ${lead._id}`).body.data._id)
    },
    // Two writes at once: on the same deal or two. A lost race is a 409 or 404, never a wrong counter.
    async pair() {
      const calls = []
      const kinds = ['edit', 'move', 'currency', 'delete']
      for (let i = 0; i < 2; i += 1) {
        const id = one()
        if (!id) continue
        const kind = pick(kinds)
        const send =
          kind === 'edit'
            ? () => api('patch', `/deals/${id}`, { value: pick(VALUES) })
            : kind === 'move'
              ? () => api('patch', `/deals/${id}/move-stage`, { stageKey: pick(KEYS) })
              : kind === 'currency'
                ? () => api('patch', `/deals/${id}`, { currency: pick(CURRENCIES) })
                : () => api('delete', `/deals/${id}`)
        calls.push({ id, kind, send: send() })
      }
      const results = await Promise.all(calls.map(async (c) => ({ ...c, res: await c.send })))
      for (const r of results) {
        ok(r.res, `pair ${r.kind} ${r.id}`, [200, 404, 409])
        if (r.kind === 'delete' && r.res.status === 200) ids.splice(ids.indexOf(r.id), 1)
        if (r.res.status === 404 && ids.includes(r.id)) ids.splice(ids.indexOf(r.id), 1)
      }
    },
  }
  const names = Object.keys(actions)
  const weights = { create: 4, edit: 3, currency: 2, move: 3, remove: 2, convert: 1, importThenConvert: 0.3, pair: 2 }
  const bag = names.flatMap((n) => Array(Math.round(weights[n] * 10)).fill(n))
  const length = 6 + Math.floor(rnd() * 12)
  for (let i = 0; i < length; i += 1) await actions[pick(bag)]()

  const fail = (what, got, want) =>
    new Error(
      `history ${index} (seed ${seed}) ${what}\n got:  ${JSON.stringify(got)}\n want: ${JSON.stringify(want)}\n ${log.join('\n ')}`,
    )
  const want = await truth(ctx.org._id)
  // 1. the counters
  const counters = (await DealStageTotal.collection.find({ orgId: ctx.org._id }).toArray())
    .filter((r) => r.count !== 0 || r.valueMinor !== 0)
    .map((r) => `${r.stageKey}|${r.currency}|${r.count}|${r.valueMinor}`)
    .sort()
  if (JSON.stringify(counters) !== JSON.stringify(show(want)))
    throw fail('counters differ from the deals', counters, show(want))
  // 2. the board, per stage and currency
  const board = (await api('get', '/deals/board')).body.data
  for (const s of board.stages) {
    const rows = [...want].filter(([k]) => k.startsWith(`${s.key}|`))
    const count = rows.reduce((n, [, r]) => n + r.count, 0)
    if (s.count !== count) throw fail(`board count of ${s.key}`, s.count, count)
    for (const [k, r] of rows) {
      const cur = k.split('|')[1]
      const got = s.totals.find((t) => t.currency === cur)?.value ?? 0
      if (Math.round(got * 100) !== r.minor) throw fail(`board total of ${k}`, got, r.minor / 100)
    }
  }
  // 3. the dashboard: deals per stage, and the open pipeline per currency
  const dash = (await api('get', '/dashboard/overview')).body.data
  for (const s of dash.dealsByStage) {
    const rows = [...want].filter(([k]) => k.startsWith(`${s.stageKey}|`))
    if (s.count !== rows.reduce((n, [, r]) => n + r.count, 0))
      throw fail(`dashboard count of ${s.stageKey}`, s.count, rows)
    for (const [k, r] of rows) {
      const got = s.totals.find((t) => t.currency === k.split('|')[1])?.value ?? 0
      if (Math.round(got * 100) !== r.minor) throw fail(`dashboard total of ${k}`, got, r.minor / 100)
    }
  }
  for (const cur of CURRENCIES) {
    const open = [...want].filter(([k]) => k.endsWith(`|${cur}`)).reduce((n, [, r]) => n + r.openMinor, 0)
    const got = dash.openPipelineTotals.find((t) => t.currency === cur)?.value ?? 0
    if (Math.round(got * 100) !== open) throw fail(`open pipeline in ${cur}`, got, open / 100)
  }
  if (process.env.DEAL_HISTORY_LOG)
    appendFileSync(process.env.DEAL_HISTORY_LOG, `history ${index} seed ${seed} steps ${log.length} ok\n`)
  return log.length
}

describe('deal histories (property)', () => {
  it(`counters, board and dashboard equal the deals after ${COUNT} random histories (seeds ${BASE_SEED + FROM}..${BASE_SEED + FROM + COUNT - 1})`, async () => {
    console.log(
      `deal histories ${FROM}..${FROM + COUNT - 1}, seeds ${BASE_SEED + FROM}..${BASE_SEED + FROM + COUNT - 1}`,
    )
    let steps = 0
    for (let i = FROM; i < FROM + COUNT; i += 1) steps += await history(i)
    console.log(
      `${COUNT} histories, ${steps} steps, all equal (seeds ${BASE_SEED + FROM}..${BASE_SEED + FROM + COUNT - 1})`,
    )
    expect(steps).toBeGreaterThan(0)
  }, 3_600_000)
})
