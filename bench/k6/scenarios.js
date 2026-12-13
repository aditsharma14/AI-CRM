// k6 scenarios for the Nimbus API against the seeded nimbus-bench database (scripts/bench/seed.mjs, BENCH_USERS=500).
// Run through scripts/bench/k6.mjs, which starts the API with a raised /api limit and TRUST_PROXY=1, sets SCENARIO, VUS and
// DURATION, and reads the summary. Every VU signs in once in setup() as its own account, from its own forged address
// (X-Forwarded-For; honoured only because the bench API trusts one hop), so neither the /api limiter nor the login
// throttle (5 per account and address, 20 per account, 50 per address) is what is measured.
import http from 'k6/http'
import { check } from 'k6'

const BASE = __ENV.BASE_URL || 'http://127.0.0.1:5099/api/v1'
const SCENARIO = __ENV.SCENARIO || 'reads'
const VUS = Number(__ENV.VUS || 10)
const DURATION = __ENV.DURATION || '20s'
const ITERATIONS = Number(__ENV.ITERATIONS || 0)
const PASSWORD = 'bench-password'

const NAMES = [
  'lead list',
  'lead list status',
  'lead search',
  'deal list',
  'deal board',
  'dashboard',
  'lead create',
  'lead update',
  'login',
  'chat',
]
const thresholds = {}
// A threshold that always holds is how k6 exports a tagged sub-metric (count, rate, percentiles) in the summary.
for (const name of NAMES) {
  thresholds[`http_req_duration{name:${name}}`] = ['max>=0']
  thresholds[`http_reqs{name:${name}}`] = ['count>=0']
  thresholds[`http_req_failed{name:${name}}`] = ['rate>=0']
  thresholds[`http_req_waiting{name:${name}}`] = ['max>=0']
}

const executor = ITERATIONS
  ? { executor: 'shared-iterations', vus: VUS, iterations: ITERATIONS, maxDuration: '5m' }
  : { executor: 'constant-vus', vus: VUS, duration: DURATION }
export const options = {
  scenarios: { [SCENARIO]: executor },
  thresholds,
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'max'],
  discardResponseBodies: false,
}

const email = (i) => (i === 0 ? 'bench-owner@bench.example' : `user${i}.org0@bench.example`)
const fake = (n) => `10.${(n >> 16) & 255}.${(n >> 8) & 255}.${n & 255}`
let counter = 0
const json = (token, extra = {}) => ({
  headers: {
    'content-type': 'application/json',
    authorization: `Bearer ${token}`,
    'x-forwarded-for': fake(++counter),
    ...extra,
  },
})

export function setup() {
  const users = SCENARIO === 'login' ? 0 : Math.max(VUS, 1)
  const tokens = []
  for (let i = 0; i < users; i++) {
    const res = http.post(`${BASE}/auth/login`, JSON.stringify({ email: email(i), password: PASSWORD }), {
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': fake(1_000_000 + i + Number(__ENV.RUN || 0) * 1000),
      },
      tags: { name: 'setup' },
    })
    if (res.status !== 200) throw new Error(`setup login ${i}: ${res.status} ${res.body}`)
    tokens.push(res.json('data.accessToken'))
  }
  return { tokens }
}

const READS = [
  ['lead list', '/leads?limit=20'],
  ['lead list status', '/leads?limit=20&status=qualified'],
  ['lead search', '/leads?limit=20&q=sharma'],
  ['deal list', '/deals?limit=20&sort=-createdAt'],
  ['deal board', '/deals/board'],
  ['dashboard', '/dashboard/overview'],
]

function get(token, name, path) {
  const res = http.get(`${BASE}${path}`, { ...json(token), tags: { name } })
  check(res, { [`${name} 200`]: (r) => r.status === 200 })
}

function write(token) {
  const created = http.post(
    `${BASE}/leads`,
    JSON.stringify({
      name: `k6 lead ${__VU}-${__ITER}`,
      email: `k6.${__VU}.${__ITER}.${Date.now()}@k6.example`,
      source: 'referral',
    }),
    { ...json(token), tags: { name: 'lead create' } },
  )
  check(created, { 'lead create 201': (r) => r.status === 201 })
  if (created.status !== 201) return
  const id = created.json('data._id')
  const updated = http.patch(`${BASE}/leads/${id}`, JSON.stringify({ status: 'contacted' }), {
    ...json(token),
    tags: { name: 'lead update' },
  })
  check(updated, { 'lead update 200': (r) => r.status === 200 })
}

export default function (data) {
  const token = data.tokens[(__VU - 1) % Math.max(data.tokens.length, 1)]
  if (SCENARIO === 'reads') {
    const [name, path] = READS[__ITER % READS.length]
    get(token, name, path)
  } else if (SCENARIO === 'writes') {
    write(token)
  } else if (SCENARIO === 'mixed') {
    // 90% reads, 10% a write pair.
    if (__ITER % 10 === 0) write(token)
    else {
      const [name, path] = READS[__ITER % READS.length]
      get(token, name, path)
    }
  } else if (SCENARIO === 'login') {
    const user = 1 + ((__VU * 7919 + __ITER * 31) % 499)
    const res = http.post(`${BASE}/auth/login`, JSON.stringify({ email: email(user), password: PASSWORD }), {
      headers: { 'content-type': 'application/json', 'x-forwarded-for': fake(2_000_000 + __VU * 100_000 + __ITER) },
      tags: { name: 'login' },
    })
    check(res, { 'login 200': (r) => r.status === 200 })
  } else if (SCENARIO === 'chat') {
    // The start of a chat answer: the time to the first byte, and to the end of the (fake provider's) stream.
    const res = http.post(`${BASE}/ai/chat`, JSON.stringify({ message: `What is the status of lead ${__ITER}?` }), {
      ...json(token),
      tags: { name: 'chat' },
    })
    check(res, { 'chat 200': (r) => r.status === 200 })
  }
}
