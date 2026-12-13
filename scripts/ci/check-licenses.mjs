// Licence gate for what ships: fails on GPL, AGPL or SSPL in the production dependencies of backend and frontend (npm)
// and of the AI service (pip, when `pip-licenses` is installed). LGPL is reported, not failed: linking rules need a
// person. Run by the Security workflow (job `licenses`) and with `npm run licenses`.
import { execFileSync } from 'node:child_process'

const DENY = /\b(A?GPL|SSPL)(?!.*LGPL)/i
const failures = []
const summary = {}

function check(label, entries) {
  for (const [name, fullText] of entries) {
    // Some packages put the whole licence text in the field: only its first line names the licence.
    const license = fullText.split('\n')[0].slice(0, 80)
    summary[label] ??= {}
    const key = license.split('\n')[0].slice(0, 60)
    summary[label][key] = (summary[label][key] ?? 0) + 1
    if (DENY.test(license) && !/^LGPL/i.test(license)) failures.push(`${label}: ${name} is ${license}`)
    if (/LGPL/i.test(license)) console.warn(`note: ${label}: ${name} is ${license} (review the linking)`)
  }
}

for (const dir of ['backend', 'frontend']) {
  const out = execFileSync(
    'npx',
    ['--yes', 'license-checker-rseidelsohn', '--production', '--excludePrivatePackages', '--json'],
    { cwd: dir, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 },
  )
  const packages = JSON.parse(out)
  check(
    dir,
    Object.entries(packages).map(([name, info]) => [name, String(info.licenses)]),
  )
}

try {
  const python = process.env.PIP_LICENSES_PYTHON ?? 'python'
  const out = execFileSync(python, ['-m', 'piplicenses', '--format=json', '--from=mixed'], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  check(
    'AI',
    JSON.parse(out).map((p) => [`${p.Name} ${p.Version}`, String(p.License)]),
  )
} catch {
  console.warn('AI: pip-licenses is not installed here; the Security workflow checks it')
}

console.log(JSON.stringify(summary, null, 2))
if (failures.length) {
  console.error(`\n${failures.length} dependency licence(s) not allowed:\n${failures.join('\n')}`)
  process.exit(1)
}
console.log('licences ok: no GPL, AGPL or SSPL in what ships')
