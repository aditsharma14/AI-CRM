// Fails when a workflow uses an action by tag or branch instead of a full commit SHA: a moved tag would run new code
// in CI with the repository's permissions. Dependabot (github-actions ecosystem) bumps the pins and their comments.
import { readdirSync, readFileSync } from 'node:fs'

const dir = '.github/workflows'
const bad = []
for (const file of readdirSync(dir).filter((f) => /\.ya?ml$/.test(f))) {
  readFileSync(`${dir}/${file}`, 'utf8')
    .split('\n')
    .forEach((line, i) => {
      const m = line.match(/^\s*(?:-\s*)?uses:\s*(\S+)/)
      if (!m || m[1].startsWith('./') || m[1].startsWith('docker://')) return
      if (!/@[0-9a-f]{40}$/.test(m[1])) bad.push(`${file}:${i + 1} ${m[1]}`)
    })
}
if (bad.length) {
  console.error(`actions not pinned to a commit SHA:\n${bad.join('\n')}`)
  process.exit(1)
}
console.log('every workflow action is pinned to a commit SHA')
