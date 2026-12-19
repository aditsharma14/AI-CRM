// Seeds the demo database: two synthetic organisations ("Nimbus Demo Co", INR; "Northwind Demo", USD) with data over the
// last 12 months and one account per role. It refuses unless DEMO_MODE=true (and, with NODE_ENV=production, also
// DEMO_SEED_ALLOWED=true), and reads every account's password from the environment (DEMO_PASSWORD_*), never from a file.
//   node scripts/seed-demo.js            creates what is missing; a second run changes nothing
//   node scripts/seed-demo.js --reset    deletes the organisations flagged isDemo (and nothing else) and rebuilds them
// The worker runs the same reset every night at 03:00 India time (docs/adr/0032).
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import { connectDB } from '../src/config/index.js'
import { assertSeedAllowed, seedDemo } from '../src/services/demoSeedService.js'

export async function main(argv = process.argv.slice(2), environment = process.env) {
  assertSeedAllowed(environment) // before any connection: a refusal touches nothing
  await connectDB()
  try {
    const { orgs } = await seedDemo({
      env: environment,
      reset: argv.includes('--reset'),
      log: (line) => console.log(line),
    })
    for (const org of orgs) console.log(`${org.name} (${org.currency}): ${org.created ? 'created' : 'unchanged'}`)
  } finally {
    await mongoose.disconnect()
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
