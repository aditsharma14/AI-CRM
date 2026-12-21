export const BASE = process.env.BASE || 'http://127.0.0.1:5000/api/v1'
let n = Math.floor(Math.random() * 200)
export function rip() {
  n++
  return `10.${(n >> 8) & 255}.${n & 255}.${Math.floor(Math.random() * 250) + 1}`
}
export async function api(method, path, { token, body, headers = {}, raw } = {}) {
  const r = await fetch(BASE + path, {
    method,
    headers: {
      'content-type': 'application/json',
      'x-forwarded-for': rip(),
      ...(token ? { authorization: 'Bearer ' + token } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (raw) return r
  let j = null
  try {
    j = await r.json()
  } catch {}
  return { s: r.status, j, h: r.headers }
}
export const PW = 'Audit-pass-12345'
export async function reg(tag) {
  const email = `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@audit.test`
  const r = await api('POST', '/auth/register-org', {
    body: { orgName: 'Org ' + tag, name: 'Owner ' + tag, email, password: PW },
  })
  if (r.s >= 300) throw new Error('reg ' + r.s + JSON.stringify(r.j))
  return { email, token: r.j.data.accessToken, user: r.j.data.user, raw: r }
}
export async function invite(owner, role, tag = 'm') {
  const email = `${tag}-${Date.now()}-${Math.floor(Math.random() * 1e6)}@audit.test`
  const r = await api('POST', '/org/members/invite', { token: owner.token, body: { email, role } })
  if (r.s >= 300) throw new Error('invite ' + r.s + JSON.stringify(r.j))
  const tok = r.j.data.inviteUrl.split('/').pop()
  return { email, tok }
}
export async function join(owner, role, tag = 'm') {
  const inv = await invite(owner, role, tag)
  const r = await api('POST', '/auth/accept-invite', { body: { token: inv.tok, name: 'U ' + tag, password: PW } })
  if (r.s >= 300) throw new Error('join ' + r.s + JSON.stringify(r.j))
  return { email: inv.email, token: r.j.data.accessToken, user: r.j.data.user }
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
