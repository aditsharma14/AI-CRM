// @ts-check
// Starts the OpenTelemetry SDK. Loaded before anything else through `node --import ./src/telemetry/register.js`, because
// the HTTP, Express, MongoDB and fetch instrumentations patch a module as it loads, so they must be in place before the
// app imports it. Off unless OTEL_ENABLED=true.
import { register } from 'node:module'

import { propagation, trace } from '@opentelemetry/api'
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http'
import { registerInstrumentations } from '@opentelemetry/instrumentation'
import { ExpressInstrumentation } from '@opentelemetry/instrumentation-express'
import { HttpInstrumentation } from '@opentelemetry/instrumentation-http'
import { MongoDBInstrumentation } from '@opentelemetry/instrumentation-mongodb'
import { UndiciInstrumentation } from '@opentelemetry/instrumentation-undici'
import { resourceFromAttributes } from '@opentelemetry/resources'
import { BatchSpanProcessor, ParentBasedSampler, TraceIdRatioBasedSampler } from '@opentelemetry/sdk-trace-base'
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node'

import { sanitizingExporter } from './sanitize.js'

/** @type {NodeTracerProvider | null} */
let provider = null

/**
 * Starts tracing once. `exporter` replaces the OTLP one (tests); every exporter is wrapped by the sanitizer.
 * @param {{ serviceName: string, endpoint?: string, ratio?: number, exporter?: import('@opentelemetry/sdk-trace-base').SpanExporter, instrument?: boolean }} options
 * @returns {void}
 */
export function startTelemetry({
  serviceName,
  endpoint = 'http://localhost:4318',
  ratio = 1,
  exporter,
  instrument = true,
}) {
  if (provider) return
  try {
    if (!instrument) throw new Error('skip')
    // import-in-the-middle, so ESM imports of instrumented packages are patched too.
    register('@opentelemetry/instrumentation/hook.mjs', import.meta.url)
  } catch {
    // Older loaders: the CJS hooks (require-in-the-middle) still cover express, mongodb and node:http.
  }
  const inner = exporter ?? new OTLPTraceExporter({ url: `${endpoint.replace(/\/+$/, '')}/v1/traces` })
  provider = new NodeTracerProvider({
    resource: resourceFromAttributes({ 'service.name': serviceName }),
    sampler: new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) }),
    spanProcessors: [new BatchSpanProcessor(sanitizingExporter(inner))],
  })
  provider.register()
  if (!instrument) return
  // OTEL_NODE_DISABLED_INSTRUMENTATIONS=express,mongodb: the standard switch, to trade detail for cost.
  const off = new Set((process.env.OTEL_NODE_DISABLED_INSTRUMENTATIONS ?? '').split(',').map((n) => n.trim()))
  const all = {
    http: () =>
      new HttpInstrumentation({
        // The container check and the metrics scrape are not worth a trace each.
        ignoreIncomingRequestHook: (req) => req.url === '/health',
      }),
    express: () => new ExpressInstrumentation({ ignoreLayersType: [/** @type {never} */ ('middleware')] }),
    // No query text: db.statement is dropped by the sanitizer as well.
    mongodb: () => new MongoDBInstrumentation({ enhancedDatabaseReporting: false }),
    undici: () => new UndiciInstrumentation(),
  }
  registerInstrumentations({
    instrumentations: Object.entries(all)
      .filter(([name]) => !off.has(name))
      .map(([, make]) => make()),
  })
}

/**
 * Sends the spans waiting in the batch now (tests; a process about to end).
 * @returns {Promise<void>}
 */
export async function flushTelemetry() {
  await provider?.forceFlush()
}

/**
 * Flushes and stops tracing (the end of a process, and tests).
 * @returns {Promise<void>}
 */
export async function shutdownTelemetry() {
  const p = provider
  provider = null
  if (!p) return
  await p.shutdown()
  trace.disable()
  propagation.disable()
}
