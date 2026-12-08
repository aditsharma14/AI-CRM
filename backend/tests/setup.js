// Per-file in-memory MongoDB; the app itself never connects (server.js does that).
import { MongoMemoryReplSet } from 'mongodb-memory-server'
import mongoose from 'mongoose'
import { afterAll, beforeAll } from 'vitest'

let replSet

// A one-node replica set, not a standalone server: lead conversion runs in a
// transaction, and MongoDB only supports transactions on replica sets.
beforeAll(async () => {
  replSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } })
  // monitorCommands: the driver emits an event for every command it sends; query-plans.test.js reads them to see which
  // queries an endpoint ran (the server's profiler can drop an entry, so a plan test can't rely on it).
  await mongoose.connect(replSet.getUri(), { monitorCommands: true })
})

afterAll(async () => {
  await mongoose.disconnect()
  await replSet?.stop()
})
