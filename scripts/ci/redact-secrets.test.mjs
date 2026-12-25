// The redaction of saved test output: each kind of secret goes, ordinary text stays, and a second pass changes nothing.
import assert from 'node:assert/strict'
import test from 'node:test'

import { redact } from '../redact-secrets.mjs'

const secrets = {
  webhook: 'whsec_' + 'a1B2c3D4e5F6g7H8',
  groq: 'gsk_' + 'x'.repeat(24),
  jwt: ['eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiIxMjM0NTY3ODkwIn0', 'abcdefghijklmnop'].join('.'),
  bearer: 'Bearer ' + 'q'.repeat(40),
  mongo: 'mongodb://app:' + 'hunter2hunter2' + '@db:27017/x',
  resetLink: '/reset-password?token=' + 'ab12cd34'.repeat(8),
}

test('every kind is removed', () => {
  for (const [kind, value] of Object.entries(secrets)) {
    const out = redact(`before ${value} after`)
    assert.ok(
      !out.includes(
        value
          .replace(/^Bearer /, '')
          .replace(/^mongodb:\/\/app:/, '')
          .replace(/^\/reset-password\?token=/, ''),
      ),
      kind,
    )
    assert.match(out, /before .*redacted.* after/, kind)
  }
  assert.match(redact(secrets.mongo), /^mongodb:\/\/app:\[redacted\]@db:27017\/x$/)
})

test('ordinary output is untouched, and redacting twice changes nothing', () => {
  const plain = ' ✓ tests/stale-save.test.js (12 tests) 4121ms\nexpected 200 to be 409\nwhsec_ is the prefix\n'
  assert.equal(redact(plain), plain)
  const once = redact(Object.values(secrets).join('\n'))
  assert.equal(redact(once), once)
})
