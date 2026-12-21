import { reg, api, join, sleep } from './lib.mjs'
const A = await reg('tenA'),
  B = await reg('tenB')
const bm = await join(B, 'manager', 'bm')
const T = A.token
const mk = async (p, b) => {
  const r = await api('POST', p, { token: T, body: b })
  if (r.s >= 300) console.log('mk fail', p, r.s, JSON.stringify(r.j))
  return r.j?.data
}
const lead = await mk('/leads', { name: 'SECRET-LEAD' }),
  co = await mk('/companies', { name: 'SECRET-CO' })
const ct = await mk('/contacts', {
  firstName: 'Sec',
  lastName: 'Ret',
  name: 'Sec Ret',
  email: 's@x.test',
  companyId: co._id,
})
const deal = await mk('/deals', { title: 'SECRET-DEAL', value: 1, stageKey: 'new', companyId: co._id })
const note = await mk('/notes', { entityType: 'lead', entityId: lead._id, body: 'SECRET-NOTE' })
const act = await mk('/activities', { type: 'call', title: 'SECRET-ACT' })
const team = await mk('/org/teams', { name: 'SECRET-TEAM' })
const tpl = await mk('/org/email-templates', { name: 'SECRET-TPL', subject: 's', body: 'b' })
const wh = await mk('/integrations/webhooks', { url: 'https://example.com/h', events: ['lead.created'] })
const inv = await api('POST', '/org/members/invite', {
  token: T,
  body: { email: `sec-${Date.now()}@audit.test`, role: 'member' },
})
const invs = await api('GET', '/org/invites', { token: T })
const invId = invs.j.data[0].id
const th = await api('POST', '/ai/chat', { token: T, body: { message: 'hello SECRET-LEAD' }, raw: true })
const txt = await th.text()
const threads = await api('GET', '/ai/chat/threads', { token: T })
const thId = threads.j?.data?.[0]?._id || threads.j?.data?.[0]?.id
console.log(
  'chat',
  th.status,
  'thread',
  thId,
  'made',
  Object.entries({ lead, co, ct, deal, note, act, team, tpl, wh })
    .map(([k, v]) => k + ':' + !!v?._id)
    .join(' '),
)
const cases = []
const rt = (m, p, b) => cases.push([m, p, b])
for (const [base, o] of [
  ['leads', lead],
  ['companies', co],
  ['contacts', ct],
  ['deals', deal],
  ['notes', note],
  ['activities', act],
]) {
  rt('GET', `/${base}/${o._id}`)
  rt('PATCH', `/${base}/${o._id}`, {})
  rt('DELETE', `/${base}/${o._id}`)
}
rt('POST', `/leads/${lead._id}/convert`, {})
rt('PATCH', `/deals/${deal._id}/move-stage`, { stageKey: 'qualified' })
rt('PATCH', `/activities/${act._id}/toggle-status`)
rt('POST', `/ai/leads/${lead._id}/brief`, {})
rt('GET', `/ai/chat/threads/${thId}`)
rt('DELETE', `/ai/chat/threads/${thId}`)
rt('GET', `/integrations/webhooks/${wh._id}/deliveries`)
rt('PATCH', `/integrations/webhooks/${wh._id}`, { active: false })
rt('DELETE', `/integrations/webhooks/${wh._id}`)
rt('POST', `/integrations/webhooks/${wh._id}/rotate-secret`, {})
rt('DELETE', `/org/invites/${invId}`)
rt('PATCH', `/org/teams/${team._id}`, { name: 'x' })
rt('DELETE', `/org/teams/${team._id}`)
rt('PATCH', `/org/email-templates/${tpl._id}`, { name: 'x' })
rt('DELETE', `/org/email-templates/${tpl._id}`)
rt('DELETE', `/org/members/${A.user.id}`)
rt('PATCH', `/org/members/${A.user.id}/role`, { role: 'member' })
rt('GET', `/imports/${'6b291d92f555a7e51751d283'}`)
const bad = []
for (const tk of [B.token, bm.token])
  for (const [m, p, b] of cases) {
    const r = await api(m, p, { token: tk, body: b })
    if (![404, 403, 400].includes(r.s)) bad.push([m, p, r.s])
    if (r.s === 403 || r.s === 400) bad.push(['non404', m, p, r.s, r.j?.error?.code])
    await sleep(30)
  }
console.log('cases', cases.length * 2, 'not-404 results:', JSON.stringify(bad))
// lists/search/export leak
for (const tk of [B.token]) {
  const out = {}
  for (const p of [
    '/leads',
    '/companies',
    '/contacts',
    '/deals',
    '/notes',
    '/activities',
    '/search?q=SECRET',
    '/notifications',
    '/notifications/activity-log',
    '/deals/board',
    '/dashboard/overview',
    '/dashboard/reports',
    '/org/invites',
    '/org/members',
    '/org/teams',
    '/org/email-templates',
    '/integrations/webhooks',
    '/ai/chat/threads',
    '/ai/queue/stats',
  ]) {
    const r = await api('GET', p, { token: tk })
    out[p] = r.s + ':' + (JSON.stringify(r.j).match(/SECRET/g) || []).length
  }
  console.log('B reads of A secrets (status:count of SECRET)', JSON.stringify(out))
  for (const res of ['leads', 'contacts', 'companies', 'deals', 'notes', 'activities']) {
    const r = await api('GET', '/exports/' + res, { token: tk, raw: true })
    const t = await r.text()
    console.log('export', res, r.status, 'SECRET in body:', /SECRET/.test(t))
  }
}
console.log('chat B asks about A secret:')
const rc = await api('POST', '/ai/chat', {
  token: B.token,
  body: { message: 'What is SECRET-LEAD SECRET-DEAL SECRET-NOTE?' },
  raw: true,
})
const ct2 = await rc.text()
console.log(
  rc.status,
  'SECRET in stream:',
  /SECRET-(LEAD|DEAL|NOTE|CO)/.test(ct2.replace(/What is[^"]*/, '')),
  ct2.slice(0, 300).replace(/\n/g, ' '),
)
