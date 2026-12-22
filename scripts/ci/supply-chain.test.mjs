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

const WORKFLOWS = fs.readdirSync(new URL('.github/workflows/', root)).filter((f) => f.endsWith('.yml'))

test('every image a workflow runs (docker run, container:) is pinned by digest, with the tag kept (audit R2-07)', () => {
  let seen = 0
  for (const file of WORKFLOWS) {
    for (const line of read(`.github/workflows/${file}`).split('\n')) {
      if (/^\s*#/.test(line)) continue
      // Images this repository builds itself (nimbus-*:arm64) are not pulled from anywhere.
      const run =
        /docker run\b.*?\s((?:[\w.-]+\.[\w.-]+\/)?[\w.-]+(?:\/[\w.-]+)*:[\w.-]+(?:@sha256:[0-9a-f]{64})?)(?:[\s"']|$)/.exec(
          line,
        )
      const container = /^\s*container:\s*(\S+)/.exec(line)
      const image = container?.[1] ?? (run && !/\bnimbus-[\w-]+:/.test(run[1]) ? run[1] : null)
      if (!image) continue
      seen += 1
      assert.match(image, /^\S+:\S+@sha256:[0-9a-f]{64}$/, `${file}: ${line.trim()}`)
    }
  }
  assert.ok(seen >= 5, `expected at least 5 pinned workflow images, found ${seen}`)
})

test('a downloaded archive is checked against a SHA-256 before it is unpacked (audit R2-07)', () => {
  for (const file of WORKFLOWS) {
    const text = read(`.github/workflows/${file}`)
    for (const m of text.matchAll(/curl [^\n]*https?:\/\/[^\n]*\.(?:tgz|tar\.gz|zip)[^\n]*/g)) {
      assert.doesNotMatch(m[0], /\|\s*(?:tar|sh|bash|unzip)\b/, `${file}: a download piped straight into ${m[0]}`)
      assert.match(text, /sha256sum -c/, `${file}: a downloaded archive is not verified`)
    }
  }
})

const DEV_ONLY = [
  '.stryker-tmp',
  'reports',
  'tests',
  'coverage',
  'stryker.config.mjs',
  'vitest.config.js',
  'vitest.mutation.config.js',
  'eslint.config.js',
]

test('the api image leaves out the mutation work dir, reports, tests, coverage and the tool configs (audit R2-08)', () => {
  const ignored = read('backend/.dockerignore')
    .split('\n')
    .map((l) => l.trim())
  for (const name of DEV_ONLY) assert.ok(ignored.includes(name), `backend/.dockerignore lacks ${name}`)
})

test('the CI docker job checks the built api image for those files (audit R2-08)', () => {
  const ci = read('.github/workflows/ci.yml')
  const step = ci.split('\n').find((l) => /compose run .*--entrypoint sh api -c/.test(l))
  assert.ok(step, 'no step runs a shell in the api image')
  for (const name of ['\\.stryker-tmp', 'reports', 'tests', 'coverage', 'stryker', 'vitest', 'eslint'])
    assert.ok(step.includes(name), `the api image check does not look for ${name}`)
})

// N5-05, N5-09, N5-10: nginx answers its own refusals in the envelope, reaches the API's /ready, and marks the shell.
test('nginx.conf: error pages are the JSON envelope, /ready is proxied, the shell has nosniff and a Referrer-Policy', () => {
  const conf = read('frontend/nginx.conf')
  for (const code of [414, 431]) assert.match(conf, new RegExp(`error_page\\s+${code}\\s+@`), `error_page ${code}`)
  // 494 is what nginx calls a header or cookie over its buffers, before it shows it as a 400 (the CI run of round 5 found it).
  assert.match(conf, /error_page\s+400\s+494\s+@bad_request;/)
  assert.match(conf, /return 400 '\{"success":false,"data":null,"error":\{"code":"BAD_REQUEST"/)
  assert.match(conf, /return 431 '\{"success":false,"data":null,"error":\{"code":"HEADERS_TOO_LARGE"/)
  assert.match(conf, /location = \/ready\s*\{\s*proxy_pass http:\/\/api:5000\/ready;/)
  assert.match(conf, /add_header X-Content-Type-Options "nosniff" always;/)
  assert.match(conf, /add_header Referrer-Policy "no-referrer" always;/)
})
