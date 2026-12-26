// `npm run e2e`: Playwright, with everything it prints (the tests and the three servers it starts) also written to
// e2e-logs/last-run.log, so a failure keeps its server log next to its trace and screenshot (test-results/). CI uploads both.
import { spawn } from 'node:child_process'
import { createWriteStream, mkdirSync } from 'node:fs'

mkdirSync('e2e-logs', { recursive: true })
const log = createWriteStream('e2e-logs/last-run.log')
const child = spawn('npx', ['playwright', 'test', ...process.argv.slice(2)], {
  shell: true, // npx is npx.cmd on Windows
  env: { ...process.env, FORCE_COLOR: '0' },
  stdio: ['inherit', 'pipe', 'pipe'],
})
for (const [from, to] of [
  [child.stdout, process.stdout],
  [child.stderr, process.stderr],
]) {
  from.on('data', (chunk) => {
    to.write(chunk)
    log.write(chunk)
  })
}
child.on('close', (code) => log.end(() => process.exit(code ?? 1)))
