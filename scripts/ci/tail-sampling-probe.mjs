// Run on the compose network by scripts/ci/observability-smoke.sh: sends synthetic traces straight to the collector so the tail
// sampler's decisions can be checked without producing a real error or a real slow request: ONE trace with an error span, ONE
// that lasts 800 ms, and N quick successful ones (each with a random id, so the 10% policy sees a spread). They carry the
// service name "tail-smoke". Prints one JSON line: the two ids to look for and the number sent.
import { randomBytes } from 'node:crypto'

const [endpoint = 'http://otel-collector:4318/v1/traces', quick = '400'] = process.argv.slice(2)
const hex = (n) => randomBytes(n).toString('hex')

function trace({ durationMs, error = false }) {
  const traceId = hex(16)
  const end = BigInt(Date.now()) * 1_000_000n
  const start = end - BigInt(durationMs) * 1_000_000n
  return {
    traceId,
    resourceSpans: [
      {
        resource: { attributes: [{ key: 'service.name', value: { stringValue: 'tail-smoke' } }] },
        scopeSpans: [
          {
            scope: { name: 'tail-sampling-probe' },
            spans: [
              {
                traceId,
                spanId: hex(8),
                name: error ? 'probe error' : durationMs > 500 ? 'probe slow' : 'probe quick',
                kind: 2,
                startTimeUnixNano: String(start),
                endTimeUnixNano: String(end),
                status: error ? { code: 2 } : { code: 1 },
              },
            ],
          },
        ],
      },
    ],
  }
}

async function send(t) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ resourceSpans: t.resourceSpans }),
  })
  if (!res.ok) throw new Error(`collector answered ${res.status}`)
}

const error = trace({ durationMs: 12, error: true })
const slow = trace({ durationMs: 800 })
await send(error)
await send(slow)
for (let i = 0; i < Number(quick); i++) await send(trace({ durationMs: 10 }))
console.log(JSON.stringify({ errorTraceId: error.traceId, slowTraceId: slow.traceId, quick: Number(quick) }))
