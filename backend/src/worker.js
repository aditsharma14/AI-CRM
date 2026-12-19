// @ts-check
// The worker: AI brief jobs, search-index jobs and the webhook relay (outbox -> deliveries -> POSTs). A process of its
// own (compose service `worker`, scale it to N). It claims queued jobs from MongoDB and runs them. On SIGTERM it finishes the job in hand, claims no other, and
// exits; compose's stop_grace_period must outlast AI_TIMEOUT_MS for that.
import { utimesSync, writeFileSync } from 'node:fs'

import mongoose from 'mongoose'

import { connectDB, env } from './config/index.js'
import { logger } from './config/logger.js'
import { startWorker } from './services/aiJobService.js'
import { startDemoReset } from './services/demoResetService.js'
import { startImportWorker } from './services/importService.js'
import { startRelay } from './services/webhookRelayService.js'
import { startMetricsServer } from './telemetry/metricsServer.js'
import { shutdownTelemetry } from './telemetry/sdk.js'

try {
  await connectDB()
} catch (err) {
  logger.fatal({ err }, 'ai worker: failed to start')
  process.exit(1)
}

startMetricsServer({ port: env.workerMetricsPort, host: env.metricsHost, log: logger })

// The container healthcheck (scripts/worker-health.js) reads this file's mtime; one file per container.
writeFileSync(env.workerHeartbeatFile, '')
const onBeat = () => {
  try {
    const now = new Date()
    utimesSync(env.workerHeartbeatFile, now, now)
  } catch (err) {
    logger.warn({ err }, 'ai worker: heartbeat file not writable')
  }
}
const worker = startWorker({ log: logger, onBeat })
const relay = startRelay({ log: logger, onBeat })
const importer = startImportWorker({ log: logger, onBeat })
// Only does anything with DEMO_MODE=true: the nightly rebuild of the demo data (ADR 0032).
const demoReset = startDemoReset({ log: logger })
logger.info(
  { workerId: worker.workerId, leaseMs: env.aiJobLeaseMs, pollMs: env.aiWorkerPollMs, aiEnabled: env.aiEnabled },
  'ai worker started',
)

let stopping = false
for (const signal of ['SIGTERM', 'SIGINT']) {
  process.on(signal, async () => {
    if (stopping) return
    stopping = true
    logger.info({ workerId: worker.workerId, signal }, 'ai worker stopping: finishing the job in hand')
    await Promise.all([worker.stop(), relay.stop(), importer.stop(), demoReset.stop()])
    await mongoose.disconnect()
    await shutdownTelemetry()
    logger.info({ workerId: worker.workerId }, 'ai worker stopped')
    process.exit(0)
  })
}
