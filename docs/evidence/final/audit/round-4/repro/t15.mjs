import { reg, api } from './lib.mjs'
const o = await reg('t15')
const urls = [
  'http://127.0.0.1/x',
  'http://localhost/x',
  'http://localhost./x',
  'http://[::1]/x',
  'http://[::ffff:7f00:1]/x',
  'http://[::ffff:127.0.0.1]/x',
  'http://2130706433/x',
  'http://0x7f.1/x',
  'http://0177.0.0.1/x',
  'http://127.1/x',
  'http://0.0.0.0/x',
  'http://169.254.169.254/latest',
  'http://[fd00::1]/x',
  'http://[64:ff9b::7f00:1]/x',
  'http://[2002:7f00:1::]/x',
  'http://10.0.0.1/x',
  'http://api:5000/x',
  'http://mongo:27017/x',
  'http://ai:8000/x',
  'http://qdrant:6333/x',
  'http://user:pw@example.com/x',
  'https://example.com:22/x',
  'ftp://example.com/x',
  'http://example.com@127.0.0.1/',
  'http://①②⑦.0.0.1/',
  'http://127.0.0.1.nip.io/x',
  'http://localtest.me/x',
  'http://[::ffff:a00:1]/x',
  'http://100.64.0.1/x',
  'http://192.0.0.8/x',
  'http://198.18.0.1/x',
]
const res = {}
for (const u of urls) {
  const r = await api('POST', '/integrations/webhooks', { token: o.token, body: { url: u, events: ['lead.created'] } })
  res[u] = r.s + (r.s < 300 ? ' ACCEPTED' : '') + ' ' + (r.j?.error?.message || '').slice(0, 50)
  if (r.s < 300) {
    await api('DELETE', '/integrations/webhooks/' + r.j.data._id, { token: o.token })
  }
}
for (const [u, v] of Object.entries(res)) console.log(v.includes('ACCEPTED') ? '!!' : '  ', u.padEnd(34), v)
