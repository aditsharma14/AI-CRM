// Fails when a source file in backend/src, AI/app or frontend/src (tests and stories aside) is over 300 lines
// (docs/conventions.md#file-size). A few demo files are over it and listed in size-baseline.json: a ratchet, they may
// shrink and never grow.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_LINES = 300
const ROOTS = [
  { dir: 'backend/src', exts: ['.js'] },
  { dir: 'AI/app', exts: ['.py'] },
  { dir: 'frontend/src', exts: ['.js', '.jsx'] },
]
/** A test or a Ladle story is not a source file for this limit. */
const NOT_SOURCE = /\.(test|stories)\.[jt]sx?$/

/** Every file under `dir` with the extension. */
function* files(dir, exts) {
  if (!existsSync(dir)) return
  for (const name of readdirSync(dir)) {
    if (name === '__pycache__' || name === 'node_modules') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path, exts)
    else if (exts.some((ext) => name.endsWith(ext)) && !NOT_SOURCE.test(name)) yield path
  }
}

/** Lines in a text, not counting a final newline. */
export function lineCount(text) {
  return text.length === 0 ? 0 : text.replace(/\n$/, '').split('\n').length
}

/** Every source file's length, as `{ file, lines }`. */
function lengths(root) {
  const out = []
  for (const { dir, exts } of ROOTS) {
    for (const file of files(join(root, dir), exts)) {
      const lines = lineCount(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
      out.push({ file: relative(root, file).replaceAll('\\', '/'), lines })
    }
  }
  return out
}

/**
 * The files over the limit, as `{ file, lines }`. A file in `baseline` may be as long as its entry says, no longer.
 * @param {string} root
 * @param {number} [limit]
 * @param {Record<string, number>} [baseline]
 */
export function tooLong(root, limit = MAX_LINES, baseline = {}) {
  return lengths(root).filter(({ file, lines }) => lines > Math.max(limit, baseline[file] ?? 0))
}

/** Baseline entries that no longer match: the file is shorter than its entry (lower it) or within the limit (remove it). */
export function staleBaseline(root, limit = MAX_LINES, baseline = {}) {
  const now = new Map(lengths(root).map(({ file, lines }) => [file, lines]))
  return Object.entries(baseline)
    .filter(([file, max]) => (now.get(file) ?? 0) <= limit || (now.get(file) ?? 0) < max)
    .map(([file, max]) => ({ file, max, lines: now.get(file) ?? 0 }))
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const baseline = JSON.parse(readFileSync(join(root, 'scripts/ci/size-baseline.json'), 'utf8'))
  const over = tooLong(root, MAX_LINES, baseline)
  const stale = staleBaseline(root, MAX_LINES, baseline)
  if (over.length) {
    console.error(`Source files over ${MAX_LINES} lines (split them; docs/conventions.md#file-size):`)
    for (const { file, lines } of over) console.error(`  ${lines}  ${file}`)
  }
  if (stale.length) {
    console.error('scripts/ci/size-baseline.json is out of date (a file got shorter: lower or remove its entry):')
    for (const { file, max, lines } of stale) console.error(`  ${file}: baseline ${max}, now ${lines}`)
  }
  if (over.length || stale.length) process.exit(1)
  console.log(
    `No file in ${ROOTS.map((r) => r.dir).join(', ')} is over ${MAX_LINES} lines, except the ${Object.keys(baseline).length} in the baseline.`,
  )
}
