// Supply-chain rules the audit asked for (round 1: R1-13, R1-14), as tests: base images are pinned by digest and Dependabot keeps
// them fresh; ci.yml's token is read-only by default; the SSH deploy runs only for a push to this repository's main.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const root = new URL('../../', import.meta.url)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')

const DOCKERFILES = ['backend/Dockerfile', 'frontend/Dockerfile', 'AI/Dockerfile']
const COMPOSE = ['docker-compose.yml', 'docker-compose.prod.yml', 'docker-compose.mail.yml']

test('every Dockerfile base image is pinned by digest, with its tag kept for Dependabot', () => {
  for (const file of DOCKERFILES) {
    const froms = read(file)
      .split('\n')
      .filter((l) => /^FROM\s/i.test(l))
    assert.ok(froms.length > 0, file)
    for (const line of froms)
      assert.match(line, /^FROM\s+\S+:\S+@sha256:[0-9a-f]{64}(\s+AS\s+\S+)?\s*$/i, `${file}: ${line}`)
  }
})

test('every image in the compose files is pinned by digest', () => {
  for (const file of COMPOSE) {
    for (const line of read(file)
      .split('\n')
      .filter((l) => /^\s+image:\s/.test(l))) {
      if (line.includes('${')) continue // an image named by a variable is set by the one who runs it
      assert.match(line, /image:\s+\S+:\S+@sha256:[0-9a-f]{64}\s*$/, `${file}: ${line.trim()}`)
    }
  }
})

test('Dependabot watches the Docker files, so the pins do not go stale', () => {
  const text = read('.github/dependabot.yml')
  for (const dir of ['/backend', '/frontend', '/AI']) {
    assert.match(text, new RegExp(`package-ecosystem: docker\\s+directory: ${dir}\\b`), `docker ${dir}`)
  }
  assert.match(text, /package-ecosystem: docker-compose\s+directory: \//)
})

test('ci.yml gives the token read access to contents by default, at the top level', () => {
  assert.match(read('.github/workflows/ci.yml'), /^permissions:\s*\n\s+contents: read\s*$/m)
})

test("the SSH deploy runs only for a push to this repository's main, or by hand", () => {
  const text = read('.github/workflows/deploy-ssh.yml')
  // The job's `if:`, written as a folded block (>-): its indented lines, joined.
  const block = text.match(/^ {4}if:\s*>-?\n((?: {6}.+\n)+)/m)
  assert.ok(block, 'a folded if: on the deploy job')
  const cond = block[1].replace(/\s+/g, ' ')
  assert.match(cond, /workflow_run\.event == 'push'/)
  assert.match(cond, /workflow_run\.head_repository\.full_name == github\.repository/)
  assert.match(cond, /workflow_run\.head_branch == 'main'/)
  assert.match(cond, /workflow_run\.conclusion == 'success'/)
  assert.match(cond, /github\.event_name == 'workflow_dispatch'/)
})

// R1-17: a Content-Security-Policy on the client (nginx) and in front of it (Caddy), with no inline or eval scripts.
const scriptSrc = (policy) => policy.match(/script-src([^;]*)/)?.[1] ?? ''

test('index.html has no inline script (the theme bootstrap is a file), so script-src needs no unsafe-inline', () => {
  const html = read('frontend/index.html')
  for (const tag of html.match(/<script\b[^>]*>/g) ?? []) assert.match(tag, /\bsrc=/, `an inline script: ${tag}`)
  assert.ok(fs.existsSync(new URL('frontend/public/theme-init.js', root)))
})

for (const [file, pattern] of [
  ['frontend/nginx.conf', /add_header\s+Content-Security-Policy\s+"([^"]+)"\s+always;/],
  ['deploy/Caddyfile', /Content-Security-Policy\s+"([^"]+)"/],
]) {
  test(`${file} sends a CSP whose scripts are 'self' only`, () => {
    const policy = read(file).match(pattern)?.[1]
    assert.ok(policy, 'a Content-Security-Policy header')
    assert.equal(scriptSrc(policy).trim(), "'self'")
    for (const needed of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "connect-src 'self'",
    ])
      assert.ok(policy.includes(needed), `${file}: ${needed}`)
    assert.ok(!/unsafe-eval/.test(policy))
  })
}

test('the Docker smoke checks that the client answers with the policy', () => {
  assert.match(read('scripts/ci/docker-smoke.sh'), /content-security-policy/i)
})

// R1-20: nothing from a developer's checkout (coverage data, Hypothesis examples, notebooks, any .env) goes into the AI image.
test('AI/.dockerignore leaves out coverage data, Hypothesis examples, notebooks and every .env file', () => {
  const lines = read('AI/.dockerignore')
    .split('\n')
    .map((l) => l.trim())
  for (const entry of ['.coverage', '.hypothesis', 'notebooks', '.env', '.env.*'])
    assert.ok(
      lines.some((l) => l === entry || l === `${entry}/`),
      `.dockerignore lists ${entry}`,
    )
})

test('the CI docker job checks the built AI image for those files', () => {
  const ci = read('.github/workflows/ci.yml')
  assert.match(ci, /docker compose run --rm --no-deps --entrypoint sh ai/)
  for (const name of ['.coverage', '.hypothesis', 'notebooks']) assert.ok(ci.includes(name), `the check names ${name}`)
})

test('weekly groq-evals: the no-key skip step runs from the repo root, because nothing is checked out yet', () => {
  const job = read('.github/workflows/weekly.yml').split(/^ {2}groq-evals:\n/m)[1]
  assert.ok(job, 'groq-evals job')
  const skip = job.split(/^ {6}- /m).find((s) => s.includes('Skip when there is no key'))
  assert.ok(skip, 'skip step')
  assert.match(
    skip,
    /working-directory:\s*\./,
    'the skip step must not use the AI/ default: it does not exist before checkout',
  )
  assert.match(skip, /::notice::/, 'a skip is a notice, not a silent echo')
})
