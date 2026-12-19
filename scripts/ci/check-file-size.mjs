// Fails when a source file in backend/src or AI/app is over 300 lines (docs/conventions.md#file-size).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

export const MAX_LINES = 300
const ROOTS = [
  { dir: 'backend/src', ext: '.js' },
  { dir: 'AI/app', ext: '.py' },
]

/** Every file under `dir` with the extension. */
function* files(dir, ext) {
  for (const name of readdirSync(dir)) {
    if (name === '__pycache__' || name === 'node_modules') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* files(path, ext)
    else if (name.endsWith(ext)) yield path
  }
}

/** Lines in a text, not counting a final newline. */
export function lineCount(text) {
  return text.length === 0 ? 0 : text.replace(/\n$/, '').split('\n').length
}

/** The files over the limit, as `{ file, lines }`. */
export function tooLong(root, limit = MAX_LINES) {
  const out = []
  for (const { dir, ext } of ROOTS) {
    for (const file of files(join(root, dir), ext)) {
      const lines = lineCount(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
      if (lines > limit) out.push({ file: relative(root, file).replaceAll('\\', '/'), lines })
    }
  }
  return out
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const root = fileURLToPath(new URL('../..', import.meta.url))
  const over = tooLong(root)
  if (over.length) {
    console.error(`Source files over ${MAX_LINES} lines (split them; docs/conventions.md#file-size):`)
    for (const { file, lines } of over) console.error(`  ${lines}  ${file}`)
    process.exit(1)
  }
  console.log(`No file in ${ROOTS.map((r) => r.dir).join(' or ')} is over ${MAX_LINES} lines.`)
}
