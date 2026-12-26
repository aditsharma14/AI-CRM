#!/usr/bin/env node
// Email through a real SMTP server (Mailpit), end to end through the browser-facing origin:
//   node scripts/smoke-mail.mjs <base-url> <mailpit-url>   e.g. http://localhost:8080 http://localhost:8025
// Register (202, no session) → the mailed link → sign-in refused until it is used → verify → sign in → a link works once →
// resend cooldown → password reset by mail → invite by mail, accepted. Exits non-zero on the first failure.
import { randomBytes } from 'node:crypto'

const base = (process.argv[2] ?? '').replace(/\/+$/, '')
const inbox = (process.argv[3] ?? '').replace(/\/+$/, '')
if (!/^https?:\/\//.test(base) || !/^https?:\/\//.test(inbox)) {
  console.error('usage: node scripts/smoke-mail.mjs <base-url> <mailpit-url>')
  process.exit(2)
}
const api = `${base}/api/v1`
const fail = (m) => {
  throw new Error(m)
}
const check = (ok, m) => (ok ? console.log(`ok   ${m}`) : fail(m))

async function call(method, path, body, token) {
  const res = await fetch(`${api}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

/** The newest mail to `to` whose text holds `pattern`; waits for delivery. Returns the pattern's first group. */
async function mailed(to, pattern, { after = 0 } = {}) {
  for (let i = 0; i < 40; i += 1) {
    const list = await (await fetch(`${inbox}/api/v1/messages?limit=100`)).json()
    for (const m of list.messages ?? []) {
      if (!m.To.some((t) => t.Address === to) || Date.parse(m.Created) < after) continue
      const text = (await (await fetch(`${inbox}/api/v1/message/${m.ID}`)).json()).Text
      const hit = pattern.exec(text)
      if (hit) return hit[1]
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  return fail(`no mail to ${to} matching ${pattern}`)
}

const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`
const email = `mail-${stamp}@smoke.test`
const password = 'correct-horse-battery'

const reg = await call('POST', '/auth/register-org', { orgName: `Mail ${stamp}`, name: 'Mia', email, password })
check(
  reg.status === 202 && reg.body?.data?.verificationRequired === true,
  `register answers 202 and needs verification (got ${reg.status} ${JSON.stringify(reg.body?.error ?? null)})`,
)
const first = await mailed(email, /verify-email\?token=([0-9a-f]{64})/)
check(Boolean(first), 'the verification mail arrived through SMTP')

const early = await call('POST', '/auth/login', { email, password })
check(
  early.status === 401 && early.body.error.code === 'INVALID_CREDENTIALS',
  'sign-in is refused before verifying, as a wrong password is',
)

const cooldown = await call('POST', '/auth/resend-verification', { email })
check(cooldown.status === 200, 'a resend inside the cooldown answers the same (and sends nothing)')

check(
  (await call('POST', '/auth/verify-email', { token: first, password: 'not-the-sign-up-password' })).status === 400,
  'the link alone, or with another password, confirms nothing',
)
check(
  (await call('POST', '/auth/verify-email', { token: first, password })).status === 200,
  'the link and the sign-up password verify the address',
)
check((await call('POST', '/auth/verify-email', { token: first, password })).status === 400, 'the link works once')
const login = await call('POST', '/auth/login', { email, password })
check(login.status === 200 && Boolean(login.body.data.accessToken), 'sign-in works after verifying')

const since = Date.now() - 1000
await call('POST', '/auth/forgot-password', { email })
const reset = await mailed(email, /reset-password\?token=([0-9a-f]{64})/, { after: since })
const newPassword = 'another-long-passphrase'
check(
  (await call('POST', '/auth/reset-password', { token: reset, password: newPassword })).status === 200,
  'reset by mailed link',
)
const relogin = await call('POST', '/auth/login', { email, password: newPassword })
check(relogin.status === 200, 'sign-in with the new password')

const invitee = `invitee-${stamp}@smoke.test`
const invited = await call(
  'POST',
  '/org/members/invite',
  { email: invitee, role: 'member' },
  relogin.body.data.accessToken,
)
check(invited.status === 201 && invited.body.data === null, 'invite answers 201 with no link in the response')
const invite = await mailed(invitee, /\/invite\/([0-9a-f]{64})/)
const accepted = await call('POST', '/auth/accept-invite', { token: invite, name: 'Ivo', password })
check(accepted.status === 200, 'the mailed invite is accepted and signs the invitee in')
console.log('mail smoke passed')
