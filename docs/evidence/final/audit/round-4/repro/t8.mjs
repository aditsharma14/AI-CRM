import { reg, api, sleep } from './lib.mjs'
import crypto from 'node:crypto'
const o = await reg('t8')
const T = o.token
const co = await api('POST', '/companies', { token: T, body: { name: 'C' } })
let st = {},
  dup = 0
for (let i = 0; i < 50; i++) {
  const key = crypto.randomUUID()
  const body = { title: 'IDEM' + i, value: 5, stageKey: 'new', companyId: co.j.data._id }
  const rs = await Promise.all(
    [1, 2, 3, 4].map(() => api('POST', '/deals', { token: T, body, headers: { 'idempotency-key': key } })),
  )
  const k = rs
    .map((r) => r.s)
    .sort()
    .join('/')
  st[k] = (st[k] || 0) + 1
  const ids = new Set(rs.filter((r) => r.s < 300).map((r) => r.j.data._id))
  if (ids.size > 1) dup++
  await sleep(400)
}
const all = await api('GET', '/deals?limit=100', { token: T })
const titles = all.j.data.map((d) => d.title)
const counts = {}
titles.forEach((t) => (counts[t] = (counts[t] || 0) + 1))
console.log(
  'outcomes',
  st,
  'differing ids across 2xx',
  dup,
  'titles with >1 deal',
  Object.values(counts).filter((c) => c > 1).length,
  'total deals',
  titles.length,
)
// same key, different body
const key2 = crypto.randomUUID()
const a = await api('POST', '/deals', {
  token: T,
  body: { title: 'A', value: 1, stageKey: 'new', companyId: co.j.data._id },
  headers: { 'idempotency-key': key2 },
})
const b = await api('POST', '/deals', {
  token: T,
  body: { title: 'B', value: 1, stageKey: 'new', companyId: co.j.data._id },
  headers: { 'idempotency-key': key2 },
})
console.log('same key diff body', a.s, b.s, b.j?.error?.code)
// key reuse across users/orgs
const o2 = await reg('t8b')
const c = await api('POST', '/companies', { token: o2.token, body: { name: 'C2' } })
const x = await api('POST', '/deals', {
  token: o2.token,
  body: { title: 'A', value: 1, stageKey: 'new', companyId: c.j.data._id },
  headers: { 'idempotency-key': key2 },
})
console.log('other org same key', x.s, x.j?.data?.orgId === o2.user.org.id)
