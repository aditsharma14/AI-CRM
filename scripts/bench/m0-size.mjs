#!/usr/bin/env node
// Sizes the seeded bench database the way Atlas M0 counts storage: uncompressed BSON documents plus their indexes
// (dbStats dataSize + indexSize), per collection, and per lead. Prints Markdown for bench/m0-sizing.md.
//   BENCH_MONGO_URI=... node scripts/bench/m0-size.mjs
import { createRequire } from 'node:module'

import { machineState } from './machine.mjs'
import { assertBenchUri, BENCH_URI } from './seed.mjs'

const mongoose = createRequire(new URL('../../backend/package.json', import.meta.url))('mongoose')
assertBenchUri(BENCH_URI)
await mongoose.connect(BENCH_URI, { autoIndex: false })
const db = mongoose.connection.db
const stats = await db.stats({ scale: 1 })
const rows = []
for (const { name } of await db.listCollections().toArray()) {
  const s = await db.command({ collStats: name })
  rows.push({ name, count: s.count, data: s.size, index: s.totalIndexSize, storage: s.storageSize })
}
rows.sort((a, b) => b.data + b.index - (a.data + a.index))
const mb = (n) => (n / 1e6).toFixed(1)
console.log(JSON.stringify(machineState()))
console.log(
  `dbStats: dataSize ${mb(stats.dataSize)} MB, indexSize ${mb(stats.indexSize)} MB, storageSize (compressed on disk) ${mb(stats.storageSize)} MB`,
)
console.log(
  '| Collection | Documents | Data MB | Index MB | Data + index MB | Bytes per doc (data + index) |\n|---|---|---|---|---|---|',
)
for (const r of rows)
  console.log(
    `| ${r.name} | ${r.count} | ${mb(r.data)} | ${mb(r.index)} | ${mb(r.data + r.index)} | ${r.count ? Math.round((r.data + r.index) / r.count) : 0} |`,
  )
const orgs = await db.collection('organizations').countDocuments()
const leads = await db.collection('leads').countDocuments()
console.log(`\norgs ${orgs}, leads ${leads}`)
await mongoose.disconnect()
