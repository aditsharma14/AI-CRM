// The README's coverage badges equal the services row of the newest saved CI backend log in docs/evidence/final/audit/
// (ci-backend-coverage-<run id>.txt), and docs/ci.md links that run. A number nobody measured can't sit on the front page (audit R1-06).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')
const dir = new URL('docs/evidence/final/audit/', root)
const saved = fs
  .readdirSync(dir)
  .filter((f) => /^ci-backend-coverage-\d+\.txt$/.test(f))
  .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]))
const newest = saved.at(-1)

test('there is saved CI coverage evidence', () => assert.ok(newest))

test('the README badges are the services row of the newest saved CI run', () => {
  const evidence = read(`docs/evidence/final/audit/${newest}`)
  const row = evidence.split('\n').find((l) => /^\s*services\s*\|/.test(l))
  assert.ok(row, 'a services row')
  const [, , branches, , lines] = row.split('|').map((c) => c.trim())
  const readme = read('readme.md')
  assert.match(readme, new RegExp(`lines%20\\(services\\)-${lines}%25`), `lines badge ${lines}`)
  assert.match(readme, new RegExp(`branches%20\\(services\\)-${branches}%25`), `branches badge ${branches}`)
  const runId = newest.match(/\d+/)[0]
  assert.ok(read('docs/ci.md').includes(`actions/runs/${runId}`), `docs/ci.md links run ${runId}`)
})
