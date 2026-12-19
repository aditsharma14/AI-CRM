// The file-size check counts lines the way an editor does and finds a file over the limit.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { lineCount, MAX_LINES, tooLong } from './check-file-size.mjs'

test('lineCount ignores one final newline and counts CRLF-normalised text', () => {
  assert.equal(lineCount(''), 0)
  assert.equal(lineCount('a\nb\n'), 2)
  assert.equal(lineCount('a\nb'), 2)
})

test('tooLong reports a file over the limit in either tree and none at the limit', () => {
  const root = mkdtempSync(join(tmpdir(), 'size-'))
  mkdirSync(join(root, 'backend', 'src'), { recursive: true })
  mkdirSync(join(root, 'AI', 'app'), { recursive: true })
  writeFileSync(join(root, 'backend', 'src', 'ok.js'), 'x\n'.repeat(MAX_LINES))
  writeFileSync(join(root, 'backend', 'src', 'big.js'), 'x\n'.repeat(MAX_LINES + 1))
  writeFileSync(join(root, 'AI', 'app', 'big.py'), 'x\n'.repeat(MAX_LINES + 5))
  const over = tooLong(root)
  assert.deepEqual(over.map((o) => o.file).sort(), ['AI/app/big.py', 'backend/src/big.js'])
})
