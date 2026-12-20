// The `any` ratchet counts the JSDoc types' `any` (and not prose), and fails on a rise or on a stale baseline.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import { compare, countAny, currentCounts } from './check-any.mjs'

test('counts any in a type position, in every tag, and nothing in prose', () => {
  assert.equal(countAny('/** @param {any} x */'), 1)
  assert.equal(countAny(' * @returns {Promise<Record<string, any>[]>}'), 1)
  assert.equal(countAny('/** @type {import("mongoose").Model<any>} */ (m)'), 1)
  assert.equal(countAny(' * @param {{ tool: string, args: any }} action'), 1)
  assert.equal(countAny('/** @type {any} */ (a), /** @type {any} */ (b)'), 2)
  assert.equal(countAny(' * Takes any record and returns it.'), 0)
  assert.equal(countAny(' * @param {string} name  any name will do'), 0)
  assert.equal(countAny('const company = 1 // any'), 0)
  assert.equal(countAny(' * @param {Anything} x'), 0)
})

test('compare reports a rise, and a fall that the baseline has not caught up with', () => {
  assert.deepEqual(compare({ a: 2 }, { a: 2 }), { more: [], fewer: [] })
  assert.deepEqual(compare({ a: 3 }, { a: 2 }).more, ['a: 3 (baseline 2)'])
  assert.deepEqual(compare({ b: 1 }, {}).more, ['b: 1 (baseline 0)'])
  assert.deepEqual(compare({ a: 1 }, { a: 2 }).fewer, ['a: 1 (baseline 2)'])
  assert.deepEqual(compare({}, { a: 2 }).fewer, ['a: 0 (baseline 2)'])
})

test('the repository holds exactly the baseline (run the check itself for the message)', async () => {
  const { readFileSync } = await import('node:fs')
  const root = new URL('../../', import.meta.url)
  const baseline = JSON.parse(readFileSync(new URL('scripts/ci/any-baseline.json', root), 'utf8'))
  const result = compare(currentCounts(new URL(root).pathname.replace(/^\/([A-Za-z]:)/, '$1')), baseline)
  assert.deepEqual(result, { more: [], fewer: [] })
})
