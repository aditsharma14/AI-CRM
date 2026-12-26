import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import { belowFloor, fileScores, onlyPresent } from './check-mutation-floors.mjs'

const report = (statuses) => ({ files: { 'src/a.js': { mutants: statuses.map((status) => ({ status })) } } })

test('a score counts killed and timed-out mutants of those tried, and leaves the ignored out', () => {
  const s = fileScores(report(['Killed', 'Timeout', 'Survived', 'NoCoverage', 'Ignored']))
  assert.equal(s['src/a.js'], 50)
})

test('a file under its floor, or missing from the report, is reported', () => {
  const scores = { 'src/a.js': 84 }
  assert.deepEqual(belowFloor(scores, { 'src/a.js': 84.9 }), [{ file: 'src/a.js', floor: 84.9, score: 84 }])
  assert.deepEqual(belowFloor(scores, { 'src/gone.js': 50 }), [{ file: 'src/gone.js', floor: 50, score: null }])
  assert.deepEqual(belowFloor(scores, { 'src/a.js': 84 }), [])
})

test('the floors file lists the three R1-16 files, none under the 2026-12-20 measured score', () => {
  const floors = JSON.parse(readFileSync(new URL('./mutation-floors.json', import.meta.url), 'utf8'))
  assert.ok(floors['src/services/leadsService.js'] >= 84.9)
  assert.ok(floors['src/services/authRecoveryService.js'] >= 89.5)
  assert.ok(floors['src/services/agentProposalView.js'] >= 100)
  assert.ok(floors['src/utils/ssrf.js'] >= 90.9)
  assert.ok(floors['src/utils/ssrfHost.js'] >= 88)
})

test('with --present only the floors of files in the report are checked (a per-file run)', () => {
  assert.deepEqual(onlyPresent({ 'src/a.js': 1, 'src/b.js': 2 }, { 'src/a.js': 90 }), { 'src/a.js': 1 })
  assert.deepEqual(onlyPresent({}, { 'src/a.js': 90 }), {})
})

test('every file in mutation-targets.json has a floor, and every target test file exists', async () => {
  const { existsSync } = await import('node:fs')
  const floors = JSON.parse(readFileSync(new URL('./mutation-floors.json', import.meta.url), 'utf8'))
  const { targets } = JSON.parse(readFileSync(new URL('../../backend/mutation-targets.json', import.meta.url), 'utf8'))
  for (const t of targets) {
    assert.ok(floors[t.file] !== undefined, `${t.file} has no floor`)
    assert.ok(existsSync(new URL(`../../backend/${t.file}`, import.meta.url)), `${t.file} is gone`)
    for (const test of t.tests)
      assert.ok(existsSync(new URL(`../../backend/${test}`, import.meta.url)), `${test} is gone`)
  }
})

test('every floor belongs to a file that a weekly job measures (the default targets or mutation-targets.json)', () => {
  const floors = JSON.parse(readFileSync(new URL('./mutation-floors.json', import.meta.url), 'utf8'))
  const { targets } = JSON.parse(readFileSync(new URL('../../backend/mutation-targets.json', import.meta.url), 'utf8'))
  const config = readFileSync(new URL('../../backend/stryker.config.mjs', import.meta.url), 'utf8')
  const measured = new Set(targets.map((t) => t.file))
  for (const file of Object.keys(floors))
    assert.ok(
      measured.has(file) || config.includes(`'${file}'`) || file.startsWith('src/policies/'),
      `${file} is measured by no job`,
    )
})
