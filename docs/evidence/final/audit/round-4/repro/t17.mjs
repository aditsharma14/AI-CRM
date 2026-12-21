import { reg, api } from './lib.mjs'
const o = await reg('t17')
const T = o.token
const probe = async (label, m, p, body, hdr) => {
  const r = await fetch('http://127.0.0.1:5000/api/v1' + p, {
    method: m,
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + T,
      'x-forwarded-for': '10.9.' + Math.floor(Math.random() * 250) + '.1',
      ...hdr,
    },
    body,
  })
  const t = await r.text()
  console.log(label.padEnd(34), r.status, t.slice(0, 110).replace(/\n/g, ' '))
}
await probe('deep array 49k', 'POST', '/leads', '['.repeat(49000) + ']'.repeat(49000))
await probe('deep obj 20k', 'POST', '/leads', '{"a":'.repeat(20000) + '1' + '}'.repeat(20000))
await probe(
  'proto pollution',
  'POST',
  '/leads',
  JSON.stringify({ name: 'x', __proto__: { admin: true }, constructor: { prototype: { x: 1 } } }),
)
await probe('$ operator in filter', 'GET', '/leads?status[$ne]=x')
await probe('$where in body', 'POST', '/leads', JSON.stringify({ name: { $gt: '' } }))
await probe('cursor garbage', 'GET', '/leads?cursor=%00%00')
await probe('limit huge', 'GET', '/leads?limit=999999999')
await probe('q regex bomb', 'GET', '/search?q=' + encodeURIComponent('(a+)+$' + 'a'.repeat(5000)))
await probe('long q 100k', 'GET', '/search?q=' + 'a'.repeat(100000))
await probe('invalid id', 'GET', '/leads/not-an-id')
await probe('dup json keys', 'POST', '/leads', '{"name":"a","name":"b","ownerId":"x"}')
await probe('utf16 charset', 'POST', '/leads', '{"name":"x"}', { 'content-type': 'application/json; charset=utf-16' })
await probe('bad path traversal', 'GET', '/exports/..%2f..%2fleads')
await probe('export unknown', 'GET', '/exports/users')
