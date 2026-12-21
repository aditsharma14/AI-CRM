// Tests for the docs checker: every failure class has a case that must be reported and one that must pass.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { checkDocs, slugger } from './check-doc-links.mjs'

function tree(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-check-'))
  for (const [name, text] of Object.entries(files)) {
    const full = path.join(root, name)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, text)
  }
  return root
}
const messages = (files) => checkDocs(tree(files)).map((e) => e.message)

test('a link to an existing file passes', () => {
  assert.deepEqual(messages({ 'readme.md': '[a](docs/a.md)', 'docs/a.md': '# A' }), [])
})

test('a link to a missing file is reported', () => {
  const out = messages({ 'readme.md': '[a](docs/missing.md)' })
  assert.equal(out.length, 1)
  assert.match(out[0], /docs\/missing\.md/)
})

test('a link to a directory passes and external links are ignored', () => {
  assert.deepEqual(messages({ 'readme.md': '[d](docs/) [e](https://example.com/x)', 'docs/a.md': '# A' }), [])
})

test('links inside code fences and inline code are not checked', () => {
  assert.deepEqual(messages({ 'readme.md': '```\n[a](nope.md)\n```\n`[b](nope.md)`' }), [])
})

test('a line anchor on a source file passes', () => {
  assert.deepEqual(messages({ 'readme.md': '[a](src/a.js#L12)', 'src/a.js': 'x' }), [])
})

test('slug: lowercase', () => {
  assert.equal(slugger()('Money Is Never Summed'), 'money-is-never-summed')
})

test('slug: punctuation stripped, backticks and numbering dropped', () => {
  assert.equal(slugger()('5. Permissions'), '5-permissions')
  assert.equal(slugger()('Derived counters: `DealStageTotal`'), 'derived-counters-dealstagetotal')
  assert.equal(slugger()("What's [the](x.md) API?"), 'whats-the-api')
})

test('slug: every space becomes a hyphen, underscores and hyphens stay', () => {
  assert.equal(slugger()('A  B'), 'a--b')
  assert.equal(slugger()('snake_case - dash'), 'snake_case---dash')
})

test('slug: a duplicate heading gets -1, -2', () => {
  const slug = slugger()
  assert.deepEqual([slug('Notes'), slug('Notes'), slug('Notes')], ['notes', 'notes-1', 'notes-2'])
})

test('an anchor that matches a heading passes, in the same file and another', () => {
  assert.deepEqual(
    messages({
      'readme.md': '[x](#a-b) [y](docs/a.md#derived-counters-x)\n## A, B',
      'docs/a.md': '## Derived counters: `X`',
    }),
    [],
  )
})

test('an anchor with no heading is reported', () => {
  const out = messages({ 'readme.md': '[x](docs/a.md#nope)', 'docs/a.md': '# A' })
  assert.equal(out.length, 1)
  assert.match(out[0], /#nope/)
})

test('the second of two equal headings is reachable as -1; headings in fences do not count', () => {
  assert.deepEqual(messages({ 'readme.md': '[x](#notes-1)\n## Notes\n## Notes' }), [])
  assert.equal(messages({ 'readme.md': '[x](#ghost)\n```\n## Ghost\n```' }).length, 1)
})

test('a symbol citation passes when the file declares it', () => {
  assert.deepEqual(
    messages({
      'readme.md': '`src/a.js::moveStage` `src/a.js::LIMIT` `src/p.py::run`',
      'src/a.js': 'export async function moveStage() {}\nconst LIMIT = 1',
      'src/p.py': 'def run():\n  pass',
    }),
    [],
  )
})

test('a symbol citation is reported when the symbol is only mentioned or the file is missing', () => {
  const out = messages({ 'readme.md': '`src/a.js::ghost` `src/none.js::x`', 'src/a.js': '// ghost()\nconst x = ghost' })
  assert.equal(out.length, 2)
})

test('a proof citation needs the quoted title inside the named file', () => {
  const spec = "it('moves a deal and logs it', () => {})"
  assert.deepEqual(messages({ 'readme.md': '`t/a.test.js::"moves a deal and logs it"`', 't/a.test.js': spec }), [])
  const out = messages({ 'readme.md': '`t/a.test.js::"never written"`', 't/a.test.js': spec })
  assert.equal(out.length, 1)
  assert.match(out[0], /never written/)
})

test('an unclosed fence is reported', () => {
  assert.equal(messages({ 'readme.md': '```mermaid\ngraph TD\nA-->B' }).length, 1)
})

test('a mermaid block must start with a known diagram type', () => {
  assert.deepEqual(messages({ 'readme.md': '```mermaid\nflowchart LR\nA-->B\n```' }), [])
  assert.equal(messages({ 'readme.md': '```mermaid\nnonsense\nA-->B\n```' }).length, 1)
})

const adr = (extra = '') =>
  `# 0001 · T\n\n## Context\nc\n## Decision\nd\n## Alternatives rejected\na\n## Consequences\nc\n## Proof\n${extra}\n`

test('an ADR needs every section and a proof or an explicit "No direct test"', () => {
  const base = { 'docs/adr/README.md': '[1](0001-t.md)' }
  assert.deepEqual(messages({ ...base, 'docs/adr/0001-t.md': adr('`t/a.test.js::"x"`'), 't/a.test.js': "it('x')" }), [])
  assert.deepEqual(messages({ ...base, 'docs/adr/0001-t.md': adr('No direct test: reason.') }), [])
  assert.equal(messages({ ...base, 'docs/adr/0001-t.md': adr('nothing') }).length, 1)
  assert.equal(messages({ ...base, 'docs/adr/0001-t.md': '# 0001 · T\n## Context\nc\n' }).length >= 1, true)
})

test('an ADR missing from the index is reported', () => {
  const out = messages({ 'docs/adr/README.md': '# Index', 'docs/adr/0001-t.md': adr('No direct test: r.') })
  assert.equal(out.length, 1)
  assert.match(out[0], /index/i)
})

test('only the scoped files are read (WORKLOG, CONTRIBUTING, bench, AI) and node_modules is skipped', () => {
  for (const name of ['WORKLOG.md', 'CONTRIBUTING.md', 'bench/a.md', 'AI/evals/r.md', 'docs/x/y.md']) {
    assert.equal(messages({ [name]: '[a](nope.md)' }).length, 1, name)
  }
  assert.deepEqual(
    messages({
      'AI/.venv/x.md': '[a](nope.md)',
      'node_modules/p/x.md': '[a](nope.md)',
      'frontend/x.md': '[a](nope.md)',
    }),
    [],
  )
})

test('an audit report may cite a source file by its short path, but the file and symbol must exist', () => {
  const report = 'docs/evidence/final/audit/round-1.md'
  assert.deepEqual(
    messages({
      [report]: '`middleware/auth.js::auth` and `thing.js::thing`',
      'backend/src/middleware/auth.js': 'export function auth() {}',
      'backend/src/services/thing.js': 'export const thing = 1',
    }),
    [],
  )
  assert.equal(
    messages({ [report]: '`middleware/auth.js::nope`', 'backend/src/middleware/auth.js': 'export function auth() {}' })
      .length,
    1,
  )
  assert.equal(messages({ [report]: '`missing.js::x`' }).length, 1)
})

test('any other document still needs the full path from the repository root', () => {
  const out = messages({
    'docs/a.md': '`middleware/auth.js::auth`',
    'backend/src/middleware/auth.js': 'export function auth() {}',
  })
  assert.equal(out.length, 1)
})

const KNOWN = (open, resolved) =>
  `# Known issues\n\n## Open findings\n${open}\n\n## Resolved\n| Date | Issue | Fix |\n|---|---|---|\n${resolved}\n`

test('known-issues: an item listed both as open and as resolved is reported (audit R1-07, R2)', () => {
  const out = messages({
    'docs/known-issues.md': KNOWN(
      '- **The chat has no UI or demo handler yet** (phase 5), and its route is not in contracts.',
      '| 2026-12-12 | **The chat has no UI or demo handler yet** | built |',
    ),
  })
  assert.equal(out.length, 1)
  assert.match(out[0], /both open and resolved/)
})

test('known-issues: the same code token in an open and a resolved title is reported', () => {
  const out = messages({
    'docs/known-issues.md': KNOWN(
      '- **Mongoose warns that `new: true` is deprecated** (the job service uses the new option).',
      "| 2026-12-13 | **Mongoose's `new: true` option was deprecated** | `returnDocument` |",
    ),
  })
  assert.equal(out.length, 1)
  assert.match(out[0], /both open and resolved/)
})

test('known-issues: different items, and a section with no table, pass', () => {
  assert.deepEqual(
    messages({
      'docs/known-issues.md': KNOWN(
        '- **Search sorts every text match in memory** (S1.9).',
        '| 2026-12-13 | **The board missed its budget** | counters |',
      ),
    }),
    [],
  )
})
