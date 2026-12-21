import { reg, api, sleep, PW } from './lib.mjs'
const o = await reg('t18')
const lg = await api('POST', '/auth/login', { body: { email: o.email, password: PW }, raw: true })
const sc = lg.headers.getSetCookie?.() || [lg.headers.get('set-cookie')]
const cookie = sc.find((c) => /refresh/i.test(c)).split(';')[0]
console.log('cookie attrs:', sc.find((c) => /refresh/i.test(c)).replace(/=[^;]+/, '=<redacted>'))
const ref = (c) => api('POST', '/auth/refresh', { headers: { cookie: c }, raw: true })
const rs = await Promise.all([1, 2, 3, 4, 5, 6].map(() => ref(cookie)))
console.log('6 parallel refresh same token:', rs.map((r) => r.status).join(','))
const newCookies = (
  await Promise.all(
    rs.map(
      async (r) =>
        r.headers
          .getSetCookie()
          .find((c) => /refresh/i.test(c))
          ?.split(';')[0],
    ),
  )
).filter(Boolean)
console.log('distinct new refresh tokens issued:', new Set(newCookies).size)
await sleep(11000)
const late = await ref(cookie)
console.log('replay after 11s grace:', late.status)
// family revoked? try one of the new ones
const after = await ref(newCookies[0])
console.log('sibling token after family revocation:', after.status)
