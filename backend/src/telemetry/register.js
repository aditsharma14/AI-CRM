// @ts-check
// `node --import ./src/telemetry/register.js src/server.js`: starts tracing before the app's imports run. It must not
// import config/index.js (that loads mongoose, and the MongoDB driver has to be loaded after the instrumentation);
// config validates the same variables when the app boots.
import 'dotenv/config'

import { startTelemetry } from './sdk.js'

if (process.env.OTEL_ENABLED === 'true') {
  const ratio = Number(process.env.OTEL_TRACES_SAMPLER_ARG ?? 0.1)
  startTelemetry({
    serviceName: process.argv[1]?.endsWith('worker.js') ? 'nimbus-worker' : 'nimbus-api',
    endpoint: process.env.OTEL_EXPORTER_OTLP_ENDPOINT || undefined,
    ratio: Number.isFinite(ratio) ? ratio : 1,
  })
}
