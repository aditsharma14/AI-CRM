#!/usr/bin/env node
// The limiter's cost, reproducibly: interleaved pairs of "no limiter" and "limiter" runs of scripts/bench/run.mjs on the
// seeded database (3 pairs, each run itself 3 x 10 s at 10 connections), then the median and spread of each side.
// The "no limiter" side needs one line the product does not have. THIS is that patch, applied for the length of the run and
// removed afterwards (also on an error or Ctrl+C), so the file in git is never changed:
//
//   in backend/src/middleware/rateLimit.js, first line of apiRateLimiter:
//     if (process.env.BENCH_NOOP) return next()
//
//   BENCH_MONGO_URI=... node scripts/bench/limiter-ab.mjs <label> ["lead list (default sort),deal board"]
import { spawnSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const label = process.argv[2]
if (!/^[\w-]+$/.test(label ?? '')) {
  console.error('usage: node scripts/bench/limiter-ab.mjs <label> [endpoint names, comma separated]')
  process.exit(2)
}
const only = process.argv[3] ?? 'lead list (default sort),deal board'
const file = new URL('../../backend/src/middleware/rateLimit.js', import.meta.url)
const original = readFileSync(file, 'utf8')
const anchor = 'export async function apiRateLimiter(req, res, next) {\n'
if (!original.includes(anchor)) throw new Error('rateLimit.js changed: update the patch in this file')
const restore = () => writeFileSync(file, original)
process.on('exit', restore)
process.on('SIGINT', () => process.exit(130))
writeFileSync(
  file,
  original.replace(anchor, `${anchor}  if (process.env.BENCH_NOOP) return next() // TEMP-BENCH (limiter-ab.mjs)\n`),
)

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]
const runs = { noop: [], limiter: [] }
for (let pair = 1; pair <= 3; pair++) {
  for (const side of ['noop', 'limiter']) {
    const name = `${label}-${side}-${pair}`
    const env = { ...process.env, BENCH_ONLY: only }
    if (side === 'noop') env.BENCH_NOOP = '1'
    const r = spawnSync(process.execPath, ['scripts/bench/run.mjs', name], {
      env,
      stdio: ['ignore', 'ignore', 'inherit'],
    })
    if (r.status !== 0) throw new Error(`${name} failed`)
    runs[side].push(JSON.parse(readFileSync(new URL(`../../bench/results/${name}.json`, import.meta.url), 'utf8')))
  }
}
restore()
console.log(JSON.stringify(runs.noop[0].machine))
console.log('\n| Endpoint | Limiter | p50 ms | p95 ms (min-max) | req/s (min-max) |\n|---|---|---|---|---|')
for (const e of runs.noop[0].results) {
  for (const side of ['noop', 'limiter']) {
    const all = runs[side].flatMap((r) => r.results.find((x) => x.name === e.name).runs)
    const p = (k) => all.map((x) => x[k])
    console.log(
      `| ${e.name} | ${side === 'noop' ? 'none' : 'on'} | ${median(p('p50'))} | ${median(p('p95'))} (${Math.min(...p('p95'))}-${Math.max(...p('p95'))}) | ${median(p('reqPerSec'))} (${Math.min(...p('reqPerSec'))}-${Math.max(...p('reqPerSec'))}) |`,
    )
  }
}
