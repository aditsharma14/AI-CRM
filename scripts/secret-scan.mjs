// Pre-commit secret scan: gitleaks (the image and rules CI uses, .gitleaks.toml) over the staged files as they are in the
// working tree after the earlier hook steps (redaction, Prettier). No Docker, no commit: a scan that cannot run is not a pass.
// Usage: node scripts/secret-scan.mjs <staged file>...
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'

const IMAGE =
  'ghcr.io/gitleaks/gitleaks:v8.30.1@sha256:c00b6bd0aeb3071cbcb79009cb16a60dd9e0a7c60e2be9ab65d25e6bc8abbb7f'
const files = process.argv.slice(2).filter((f) => existsSync(f))
if (!files.length) process.exit(0)

const dir = mkdtempSync(join(tmpdir(), 'secret-scan-'))
try {
  for (const f of files) {
    const to = join(dir, relative(process.cwd(), resolve(f))) // lint-staged passes absolute paths
    mkdirSync(dirname(to), { recursive: true })
    copyFileSync(f, to)
  }
  const r = spawnSync(
    'docker',
    [
      'run',
      '--rm',
      '-v',
      `${dir}:/scan:ro`,
      '-v',
      `${resolve('.gitleaks.toml')}:/config.toml:ro`,
      IMAGE,
      'detect',
      '--no-git',
      '--source',
      '/scan',
      '--config',
      '/config.toml',
      '--redact',
      '--no-banner',
    ],
    { encoding: 'utf8' },
  )
  if (r.error || r.status === 125 || r.status === 126 || r.status === 127) {
    console.error(
      'secret scan could not run (is Docker running?). The commit is blocked: a scan that did not run is not a pass.',
    )
    console.error(r.error?.message ?? r.stderr)
    process.exit(1)
  }
  if (r.status !== 0) {
    console.error(r.stdout + r.stderr)
    console.error(
      'secret scan: a staged file looks like it holds a secret. Remove it, or (for a reviewed false positive) allowlist it in .gitleaks.toml with the reason.',
    )
    process.exit(1)
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
