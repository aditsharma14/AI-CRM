// The AI service in the compose files has no database: no MONGO* env, no depends_on mongo (ADR 0014).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** The text of one top-level service block (two-space indent) in a compose file, or '' when it has none. */
export function serviceBlock(text, name) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((l) => l === `  ${name}:`)
  if (start < 0) return ''
  const end = lines.findIndex((l, i) => i > start && /^ {0,2}[\w-]+:/.test(l))
  // Comments are prose, not config: a comment about MongoDB must not fail the check.
  return lines
    .slice(start, end < 0 ? undefined : end)
    .filter((l) => !l.trim().startsWith('#'))
    .join('\n')
}

const composeFiles = fs.readdirSync(root).filter((f) => /^docker-compose.*\.ya?ml$/.test(f))

test('the compose files are found and the base one defines the ai service', () => {
  assert.ok(composeFiles.includes('docker-compose.yml'))
  assert.notEqual(serviceBlock(fs.readFileSync(path.join(root, 'docker-compose.yml'), 'utf8'), 'ai'), '')
})

for (const file of composeFiles) {
  const block = serviceBlock(fs.readFileSync(path.join(root, file), 'utf8'), 'ai')
  test(`${file}: the ai service has no MONGO env and no depends_on mongo`, () => {
    assert.doesNotMatch(block, /MONGO/i)
    assert.doesNotMatch(block, /depends_on[\s\S]*mongo/i)
  })
}

test('AI/.env.example holds no MONGO setting', () => {
  assert.doesNotMatch(fs.readFileSync(path.join(root, 'AI', '.env.example'), 'utf8'), /MONGO/i)
})
