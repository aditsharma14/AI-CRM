// The load side of scripts/bench/login.mjs, in its own process so the client's work doesn't land on the server's event
// loop. Waits for "go" on stdin, then sends one login per account all at once (each from its own X-Forwarded-For, so
// the throttle sees different IPs) and prints each request's latency in ms as JSON.
//   node scripts/bench/login-client.mjs <port> <accounts-json>
import { performance } from 'node:perf_hooks'

const [port, accountsJson] = process.argv.slice(2)
const accounts = JSON.parse(accountsJson)

process.stdout.write('ready\n')
await new Promise((resolve) => process.stdin.once('data', resolve))

const latencies = await Promise.all(
  accounts.map(async ({ email, password }, i) => {
    const start = performance.now()
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': `10.1.${Math.floor(i / 250)}.${(i % 250) + 1}`,
      },
      body: JSON.stringify({ email, password }),
    })
    await res.arrayBuffer()
    if (res.status !== 200) throw new Error(`login answered ${res.status}`)
    return performance.now() - start
  }),
)
// Close stdin and leave only once the answer is flushed: calling process.exit() with stdin still open crashed this
// process on Windows now and then (exit code 0xC0000409), before the answer was written.
process.stdin.destroy()
process.stdout.write(`${JSON.stringify(latencies)}\n`, () => process.exit(0))
