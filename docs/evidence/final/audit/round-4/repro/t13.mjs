import { reg, api, join } from './lib.mjs'
const o = await reg('t13')
const a = await join(o, 'admin', 'adm')
const r = await api('PATCH', '/org/members/' + a.user.id + '/role', { token: o.token, body: { role: 'member' } })
console.log('owner demotes admin->member', r.s)
const w = await api('POST', '/integrations/webhooks', {
  token: a.token,
  body: { url: 'https://example.com/steal', events: ['lead.created'] },
})
console.log('demoted admin creates webhook', w.s, w.j?.data?._id ? '(created)' : '')
const inv = await api('POST', '/org/members/invite', {
  token: a.token,
  body: { email: `dem-${Date.now()}@audit.test`, role: 'manager' },
})
console.log('demoted admin invites manager', inv.s)
const ex = await api('GET', '/exports/leads', { token: a.token, raw: true })
console.log('demoted admin exports', ex.status)
const rf = await api('GET', '/org/members', { token: a.token })
console.log('list members', rf.s)
