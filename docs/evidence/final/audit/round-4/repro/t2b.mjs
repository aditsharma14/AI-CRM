import { reg, api, join, sleep } from './lib.mjs'
const o = await reg('t2b')
const us = [o]
for (let i = 0; i < 3; i++) us.push(await join(o, 'admin', 'x' + i))
let k = 0
const tk = () => us[k++ % 4].token
let st = {},
  orphN = 0,
  orphA = 0,
  N = 50,
  via = 0
for (let i = 0; i < N; i++) {
  const l = await api('POST', '/leads', { token: tk(), body: { name: 'L' + i } })
  const id = l.j.data._id
  const [d, n, a] = await Promise.all([
    api('DELETE', '/leads/' + id, { token: tk() }),
    api('POST', '/notes', { token: tk(), body: { entityType: 'lead', entityId: id, body: 'race note ' + i } }),
    api('POST', '/activities', {
      token: tk(),
      body: { type: 'call', title: 'race act ' + i, linkedTo: { entityType: 'lead', entityId: id } },
    }),
  ])
  const key = `delete${d.s}/note${n.s}/activity${a.s}`
  st[key] = (st[key] || 0) + 1
  const gone = (await api('GET', '/leads/' + id, { token: tk() })).s === 404
  const nn = await api('GET', '/notes?entityType=lead&entityId=' + id, { token: tk() }),
    aa = await api('GET', '/activities?entityType=lead&entityId=' + id, { token: tk() })
  if (gone && nn.j.data.length) orphN++
  if (gone && aa.j.data.length) orphA++
  await sleep(500)
}
const all = await api('GET', '/notes?limit=100', { token: o.token })
console.log(`${N} iterations of parallel DELETE lead + POST note + POST activity`)
console.log('outcomes', st)
console.log('lead gone AND its note still stored:', orphN, '; its activity still stored:', orphA)
console.log(
  'notes visible in the org-wide /notes list whose lead is deleted: (sample count of list)',
  all.j.data.length,
)
