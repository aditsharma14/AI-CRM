// Writes docs/openapi.json from the routes (src/openapi.js). `npm run openapi`; a test fails when the file is stale.
import { writeFileSync } from 'node:fs'

import { buildOpenApi } from '../src/openapi.js'

const { spec, unrepresentable } = buildOpenApi()
writeFileSync(new URL('../../docs/openapi.json', import.meta.url), `${JSON.stringify(spec, null, 2)}\n`)
console.log(
  `${Object.keys(spec.paths).length} paths written; ${unrepresentable.length} parts Zod cannot express as JSON Schema:`,
)
for (const u of unrepresentable) console.log(`  ${u.where}: ${u.reason}`)
