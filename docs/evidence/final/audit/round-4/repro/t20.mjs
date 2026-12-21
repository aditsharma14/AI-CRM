import { reg, api, join, sleep } from './lib.mjs'
const o = await reg('t20')
const us = [o]
for (let i = 0; i < 3; i++) us.push(await join(o, 'admin', 'x' + i))
let k = 0
const tk = () => us[k++ % 4].token
const st = {}
let dealsOrphan = 0,
  N = 50
for (let i = 0; i < N; i++) {
  const l = (await api('POST', '/leads', { token: tk(), body: { name: 'CV' + i } })).j.data
  const [c1, c2, d] = await Promise.all([
    api('POST', `/leads/${l._id}/convert`, { token: tk(), body: {} }),
    api('POST', `/leads/${l._id}/convert`, { token: tk(), body: {} }),
    api('DELETE', `/leads/${l._id}`, { token: tk() }),
  ])
  const key = `convert${c1.s}/convert${c2.s}/delete${d.s}`
  st[key] = (st[key] || 0) + 1
  await sleep(450)
}
const deals = await api('GET', '/deals?limit=100', { token: o.token })
const titles = {}
deals.j.data.forEach((x) => (titles[x.title] = (titles[x.title] || 0) + 1))
console.log(N, 'iterations (2x convert + delete in parallel):', st)
console.log(
  'deals total',
  deals.j.data.length,
  '; titles with more than one deal (double convert):',
  Object.values(titles).filter((c) => c > 1).length,
)
