// Runs Stryker on ONE file from mutation-targets.json with only the tests listed for it, then checks that file's floor.
// Usage (in backend/): npm run mutation:file -- src/services/credentialService.js
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const file = process.argv[2]
const { targets } = JSON.parse(readFileSync(new URL('../mutation-targets.json', import.meta.url), 'utf8'))
const target = targets.find((t) => t.file === file)
if (!target) {
  console.error(`${file} is not in mutation-targets.json`)
  process.exit(2)
}
const run = spawnSync(
  'npx',
  [
    'stryker',
    'run',
    'stryker.files.config.mjs',
    '--mutate',
    file,
    '--incrementalFile',
    `reports/inc-${basename(file, '.js')}.json`,
  ],
  { stdio: 'inherit', shell: true, env: { ...process.env, MUTATION_TESTS: target.tests.join(' ') } },
)
if (run.status !== 0) process.exit(run.status ?? 1)
const floors = spawnSync('node', ['../scripts/ci/check-mutation-floors.mjs', '--present'], {
  stdio: 'inherit',
  shell: true,
})
process.exit(floors.status ?? 1)
