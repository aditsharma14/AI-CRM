import { reg, api, join, invite, PW } from './lib.mjs'
const o = await reg('t1')
const a = await join(o, 'admin', 'adm')
// admin invites a manager, then owner removes admin
const inv = await invite(a, 'manager', 'byadmin')
// admin creates a webhook (public URL guard: example.com)
const wh = await api('POST', '/integrations/webhooks', {
  token: a.token,
  body: { url: 'https://example.com/hook', events: ['*'].filter(() => false).concat([]) },
})
console.log('webhook create', wh.s, JSON.stringify(wh.j?.error || wh.j?.data?._id))
const rm = await api('DELETE', '/org/members/' + a.user.id, { token: o.token })
console.log('remove admin', rm.s)
const after = await api('GET', '/leads', { token: a.token })
console.log('removed admin token ->', after.s)
const invs = await api('GET', '/org/invites', { token: o.token })
console.log('pending invites after removal', invs.s, invs.j.data.length)
const acc = await api('POST', '/auth/accept-invite', { body: { token: inv.tok, name: 'X', password: PW } })
console.log('invite by removed admin accepted ->', acc.s, acc.j?.data?.user?.role)
const whs = await api('GET', '/integrations/webhooks', { token: o.token })
console.log('webhooks still present', whs.s, whs.j.data?.length)
