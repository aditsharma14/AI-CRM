#!/usr/bin/env node
// What does tracing cost? Runs scripts/bench/run.mjs (the lead list and the pipeline board, 100k-lead bench database)
// with tracing off, on at sampler 1.0, on at 0.1, and off once more (to show the run-to-run drift of the machine), and
// writes bench/results/tracing-<variant>.json. Spans go to a local sink that accepts and drops them, so the numbers are
// the cost of making and exporting spans, not of any collector.
//   node scripts/bench/seed.mjs && node scripts/bench/tracing.mjs
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'

const sink = createServer((req, res) => {
  req.resume()
  req.on('end', () => res.writeHead(200, { 'content-type': 'application/json' }).end('{}'))
})
await new Promise((resolve) => sink.listen(0, '127.0.0.1', resolve))
const endpoint = `http://127.0.0.1:${sink.address().port}`

// TRACING_VARIANTS='[["name",{"ENV":"x"}]]' replaces the list (to try one instrumentation off).
const VARIANTS = process.env.TRACING_VARIANTS
  ? JSON.parse(process.env.TRACING_VARIANTS)
  : [
      ['off-1', { OTEL_ENABLED: 'false' }],
      ['on-1_0', { OTEL_ENABLED: 'true', OTEL_TRACES_SAMPLER_ARG: '1' }],
      ['on-0_1', { OTEL_ENABLED: 'true', OTEL_TRACES_SAMPLER_ARG: '0.1' }],
      ['off-2', { OTEL_ENABLED: 'false' }],
    ]

for (const [name, extra] of VARIANTS) {
  console.log(`\n=== tracing ${name} ===`)
  const code = await new Promise((resolve) => {
    const child = spawn(process.execPath, ['scripts/bench/run.mjs', `tracing-${name}`], {
      stdio: 'inherit',
      env: {
        ...process.env,
        BENCH_ONLY: process.env.BENCH_ONLY ?? 'lead list (default sort),deal board',
        OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
        ...extra,
      },
    })
    child.on('exit', resolve)
  })
  if (code !== 0) process.exit(code ?? 1)
}
sink.close()
