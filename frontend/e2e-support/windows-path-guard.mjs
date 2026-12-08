// Imported by both Playwright configs. On Windows Playwright stops the servers it started with `taskkill`; if that isn't
// on PATH the call fails silently and the run hangs in teardown after the tests pass (docs/conventions.md#end-to-end-playwright).
// Failing here, while the config loads, is before any server starts, so a bad PATH costs a second, not a hung run.
import { spawnSync } from 'node:child_process'

export function assertTaskkillOnPath() {
  if (process.platform !== 'win32') return
  const found = spawnSync('where.exe', ['taskkill'], { encoding: 'utf8' })
  if (found.error || found.status !== 0) {
    throw new Error(
      'C:\\Windows\\System32 is not on PATH; Playwright cannot stop its servers (taskkill was not found), and the run ' +
        'would hang in teardown. Add it for this shell, e.g. in Git Bash: export PATH="/c/Windows/System32:$PATH".',
    )
  }
}
