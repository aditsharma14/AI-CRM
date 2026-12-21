// @ts-check
// Connects to MongoDB, then starts the HTTP listener.
import app from './app.js'
import { connectDB, env } from './config/index.js'
import { logger } from './config/logger.js'
import { startMetricsServer } from './telemetry/metricsServer.js'
import { shutdownTelemetry } from './telemetry/sdk.js'
import { handleClientError } from './utils/clientError.js'

try {
  await connectDB()
  logger.info('MongoDB connected')
  if (env.jwtSecretGenerated)
    logger.warn(
      'JWT_ACCESS_SECRET is not set: using a random one for this process, so sessions end on restart. Set one in .env to keep them.',
    )

  startMetricsServer({ port: env.metricsPort, host: env.metricsHost, log: logger })
  const server = app.listen(env.port, () => {
    // trustProxy in the startup line, so the logs show which hop count it runs with.
    logger.info({ port: env.port, nodeEnv: env.nodeEnv, trustProxy: env.trustProxy }, 'listening')
  })
  // A request Node refuses before Express (oversized headers) gets the envelope too (audit N4-05).
  server.on('clientError', handleClientError)
  // Spans still in the batch are sent before the process ends.
  for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
      server.close()
      shutdownTelemetry().finally(() => process.exit(0))
    })
  }
} catch (err) {
  logger.fatal({ err }, 'failed to start')
  process.exit(1)
}
