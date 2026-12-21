import { reg, api, sleep } from './lib.mjs'
import { execSync } from 'node:child_process'
const o = await reg('t10')
const t = async (label, fn) => {
  const s = Date.now()
  let r
  try {
    r = await Promise.race([fn(), sleep(70000).then(() => ({ s: 'CLIENT-TIMEOUT-70s' }))])
  } catch (e) {
    r = { s: 'ERR ' + e.message }
  }
  console.log(label, r.s, r.j?.error?.code || '', Date.now() - s + 'ms')
}
execSync('docker pause ai-crm-mongo-1')
try {
  await t('GET /leads (hung mongo)', () => api('GET', '/leads', { token: o.token }))
  await t('POST /leads (hung mongo)', () => api('POST', '/leads', { token: o.token, body: { name: 'x' } }))
  await t('GET /health', () => api('GET', '/health'))
  await t('GET /ready', () => api('GET', '/ready'))
  await t('login (hung mongo)', () =>
    api('POST', '/auth/login', { body: { email: 'a@audit.test', password: 'xxxxxxxx1' } }),
  )
} finally {
  execSync('docker unpause ai-crm-mongo-1')
}
const s = Date.now()
for (;;) {
  const r = await api('GET', '/leads', { token: o.token })
  if (r.s === 200) {
    console.log('recovered after unpause in', Date.now() - s, 'ms')
    break
  }
  if (Date.now() - s > 60000) {
    console.log('NOT recovered in 60s', r.s)
    break
  }
  await sleep(1000)
}
