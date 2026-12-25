// Prettier on the files git tracks (and the ones about to be: untracked but not ignored), so a private folder kept out of
// the repository with .git/info/exclude is not checked. CI has only tracked files, so it checks the same set as before.
import { spawnSync } from 'node:child_process'

const git = spawnSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
})
if (git.status !== 0) throw new Error(git.stderr)
const files = git.stdout.split('\0').filter(Boolean)
let failed = false
for (let i = 0; i < files.length; i += 200) {
  const r = spawnSync(
    process.execPath,
    ['node_modules/prettier/bin/prettier.cjs', '--check', '--ignore-unknown', ...files.slice(i, i + 200)],
    { stdio: 'inherit' },
  )
  if (r.status !== 0) failed = true
}
process.exit(failed ? 1 : 0)
