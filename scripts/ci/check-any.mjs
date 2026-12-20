// A ratchet on `any` in backend/src's JSDoc types (CLAUDE.md rule 9, audit R1-15): the count per file may fall, never rise.
// The baseline is any-baseline.json; a file with no entry has none, so a new file starts clean. Lower the baseline when
// you remove one (the check says so); never raise it to make a change pass.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const TAG_LINE = /@(param|returns?|type|typedef|property|template|callback|satisfies)\b/
const BRACES = /\{[^}]*\}/g
const ANY = /(?<![\w.'"$-])any(?![\w'"$-])/g

/** How many `any` the JSDoc types in this text hold: inside the braces of a tag line only, so prose never counts. */
export function countAny(text) {
  let n = 0
  for (const line of text.split('\n')) {
    if (!TAG_LINE.test(line)) continue
    for (const group of line.match(BRACES) ?? []) n += (group.match(ANY) ?? []).length
  }
  return n
}

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path)
    else if (name.endsWith('.js')) yield path
  }
}

/** Counts per file (only files with at least one), keyed by path from the repository root. */
export function currentCounts(root) {
  const out = {}
  for (const file of files(join(root, 'backend/src'))) {
    const n = countAny(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
    if (n > 0) out[relative(root, file).replaceAll('\\', '/')] = n
  }
  return out
}

/** Differences from the baseline: `more` files hold more than allowed, `fewer` hold less (the baseline is stale). */
export function compare(current, baseline) {
  const more = []
  const fewer = []
  for (const file of new Set([...Object.keys(current), ...Object.keys(baseline)])) {
    const now = current[file] ?? 0
    const allowed = baseline[file] ?? 0
    if (now > allowed) more.push(`${file}: ${now} (baseline ${allowed})`)
    if (now < allowed) fewer.push(`${file}: ${now} (baseline ${allowed})`)
  }
  return { more, fewer }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const baseline = JSON.parse(readFileSync(join(root, 'scripts/ci/any-baseline.json'), 'utf8'))
  const { more, fewer } = compare(currentCounts(root), baseline)
  if (more.length) console.error(`more \`any\` than the baseline allows:\n${more.join('\n')}`)
  if (fewer.length)
    console.error(`fewer \`any\` than the baseline: lower scripts/ci/any-baseline.json:\n${fewer.join('\n')}`)
  if (more.length || fewer.length) process.exit(1)
  const total = Object.values(baseline).reduce((a, b) => a + b, 0)
  console.log(
    `no more \`any\` in backend/src JSDoc than the baseline (${total} in ${Object.keys(baseline).length} files)`,
  )
}
