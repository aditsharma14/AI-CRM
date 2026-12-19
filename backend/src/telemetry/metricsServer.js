// @ts-check
// The /metrics listener: a port of its own, never the public one (nginx proxies only the api's port, and compose
// publishes no metrics port). Serves nothing but /metrics.
import { createServer } from 'node:http'

import AiJob from '../models/AiJob.js'
import OutboxEvent from '../models/OutboxEvent.js'
import RagIndexJob from '../models/RagIndexJob.js'
import WebhookDelivery from '../models/WebhookDelivery.js'
import {
  aiJobOldestAge,
  aiJobsQueued,
  outboxOldestAge,
  outboxUnrelayed,
  registry,
  webhookDeadDeliveries,
  webhookDeliveriesQueued,
} from './metrics.js'

/**
 * Queue depth and the oldest job's age are read when Prometheus scrapes, so they are right even if no worker runs.
 * @returns {Promise<void>}
 */
async function readQueues() {
  for (const [queue, Model] of /** @type {[string, import('mongoose').Model<any>][]} */ ([
    ['brief', AiJob],
    ['index', RagIndexJob],
  ])) {
    const [depth, oldest] = await Promise.all([
      Model.countDocuments({ state: 'queued' }),
      Model.findOne({ state: 'queued' }).sort({ createdAt: 1 }).select('createdAt').lean(),
    ])
    aiJobsQueued.set({ queue }, depth)
    aiJobOldestAge.set({ queue }, oldest ? (Date.now() - new Date(oldest.createdAt).getTime()) / 1000 : 0)
  }
  const [unrelayed, oldestEvent, queued, dead] = await Promise.all([
    OutboxEvent.countDocuments({ relayed: false }),
    OutboxEvent.findOne({ relayed: false }).sort({ createdAt: 1 }).select('createdAt').lean(),
    WebhookDelivery.countDocuments({ state: 'queued' }),
    WebhookDelivery.countDocuments({ state: 'dead' }),
  ])
  outboxUnrelayed.set(unrelayed)
  outboxOldestAge.set(oldestEvent ? (Date.now() - new Date(oldestEvent.createdAt).getTime()) / 1000 : 0)
  webhookDeliveriesQueued.set(queued)
  webhookDeadDeliveries.set(dead)
}

/**
 * @param {{ port: number, host: string, log: import('pino').Logger }} options port 0 starts nothing.
 * @returns {import('node:http').Server | null}
 */
export function startMetricsServer({ port, host, log }) {
  if (!port) return null
  const server = createServer(async (req, res) => {
    if (req.method !== 'GET' || req.url?.split('?')[0] !== '/metrics') {
      res.writeHead(404).end()
      return
    }
    try {
      await readQueues().catch((err) => log.warn({ err }, 'metrics: queue gauges not read'))
      res.writeHead(200, { 'content-type': registry.contentType })
      res.end(await registry.metrics())
    } catch (err) {
      log.error({ err }, 'metrics: scrape failed')
      res.writeHead(500).end()
    }
  })
  // A port that cannot be bound is logged, never an uncaught error that takes the api down with it.
  server.on('error', (err) => log.error({ err, port, host }, 'metrics: listener failed'))
  server.listen(port, host, () => log.info({ port, host }, 'metrics listening'))
  return server
}
