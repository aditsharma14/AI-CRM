// Container healthcheck for the worker (no port to probe): healthy when its heartbeat file is newer than about three
// polls. The floor keeps a 20 ms test poll from flapping; the default 500 ms poll gives 3 s.
import { statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const file = process.env.WORKER_HEARTBEAT_FILE || join(tmpdir(), 'nimbus-worker-heartbeat')
const poll = Number(process.env.AI_WORKER_POLL_MS) || 500
const maxAgeMs = Math.max(3 * poll, 3000)
try {
  const age = Date.now() - statSync(file).mtimeMs
  if (age > maxAgeMs) throw new Error(`heartbeat is ${Math.round(age)} ms old (limit ${maxAgeMs})`)
} catch (err) {
  console.error(`worker unhealthy: ${err.message}`)
  process.exit(1)
}
