import { reg, api, join, invite } from './lib.mjs'
const o = await reg('t14')
const m = await join(o, 'member', 'mem')
const mg = await join(o, 'manager', 'mgr')
await invite(o, 'admin', 'pend')
await api('POST', '/integrations/webhooks', {
  token: o.token,
  body: { url: 'https://example.com/x', events: ['lead.created'] },
})
for (const [n, u] of [
  ['member', m],
  ['manager', mg],
]) {
  const al = await api('GET', '/notifications/activity-log?limit=50', { token: u.token })
  const msgs = (al.j?.data || []).map((x) => x.action + ': ' + x.message)
  console.log(n, 'activity-log', al.s, 'entries', msgs.length)
  console.log(
    '  admin-type entries visible:',
    msgs.filter((x) => /member_invite|webhook|role|member_remove/.test(x)).slice(0, 5),
  )
  const inv = await api('GET', '/org/invites', { token: u.token })
  const mem = await api('GET', '/org/members', { token: u.token })
  const nt = await api('GET', '/notifications', { token: u.token })
  console.log(
    '  /org/invites',
    inv.s,
    '/org/members',
    mem.s,
    '(emails shown:',
    (mem.j?.data || []).some((x) => x.email),
    ') /notifications',
    nt.s,
    (nt.j?.data || []).length,
  )
  const org = await api('GET', '/org', { token: u.token })
  console.log('  GET /org', org.s, Object.keys(org.j?.data || {}).join(','))
}
