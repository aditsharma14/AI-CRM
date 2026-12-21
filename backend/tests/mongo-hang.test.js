// A database that hangs (accepts the connection, then says nothing) fails a request after socketTimeoutMS instead of
// holding it for 45 s (audit N4-02). The test puts a TCP proxy between a client and the in-memory mongod and freezes it.
import net from 'node:net'

import mongoose from 'mongoose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { mongoClientOptions, QUERY_MAX_TIME_MS } from '../src/config/index.js'

let proxy
let frozen = false
let port
const sockets = new Set()

beforeAll(async () => {
  const [host, target] = mongoose.connection.getClient().options.hosts.map((h) => [h.host, h.port])[0]
  proxy = net.createServer((client) => {
    const upstream = net.connect(target, host)
    sockets.add(client).add(upstream)
    const pipe = (from, to) => from.on('data', (d) => !frozen && to.write(d))
    pipe(client, upstream)
    pipe(upstream, client)
    for (const s of [client, upstream]) s.on('error', () => {}).on('close', () => sockets.delete(s))
  })
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r))
  port = proxy.address().port
})
afterAll(async () => {
  for (const s of sockets) s.destroy()
  await new Promise((r) => proxy.close(r))
})

describe('a hung MongoDB', () => {
  it('fails a read within the socket timeout, as a network timeout the error handler turns into a 503', async () => {
    frozen = false
    const conn = await mongoose
      .createConnection(`mongodb://127.0.0.1:${port}/hang`, {
        ...mongoClientOptions,
        directConnection: true,
      })
      .asPromise()
    try {
      await conn.db.collection('things').insertOne({ a: 1 })
      frozen = true
      const started = Date.now()
      const err = await conn.db
        .collection('things')
        .find({})
        .toArray()
        .catch((e) => e)
      const took = Date.now() - started
      console.log(
        `hung read failed after ${took} ms with ${err?.name} (socketTimeoutMS ${mongoClientOptions.socketTimeoutMS})`,
      )
      expect(err?.name).toBe('MongoNetworkTimeoutError')
      // The read times out, and so does the driver's one retry on a fresh connection: both are bounded now.
      expect(took).toBeGreaterThanOrEqual(mongoClientOptions.socketTimeoutMS - 500)
      expect(took).toBeLessThan(mongoClientOptions.socketTimeoutMS + mongoClientOptions.connectTimeoutMS + 6000)
    } finally {
      frozen = false
      await conn.close(true)
    }
  }, 30_000)

  it('the limits are the ones the docs state', () => {
    expect(mongoClientOptions).toEqual({
      serverSelectionTimeoutMS: 3000,
      connectTimeoutMS: 3000,
      socketTimeoutMS: 5000,
    })
    expect(QUERY_MAX_TIME_MS).toBe(4000)
  })
})
