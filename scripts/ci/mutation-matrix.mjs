// The weekly job's matrix: one entry per file in backend/mutation-targets.json, as the JSON `fromJSON` reads.
import { readFileSync } from 'node:fs'

const { targets } = JSON.parse(readFileSync(new URL('../../backend/mutation-targets.json', import.meta.url), 'utf8'))
console.log(JSON.stringify({ file: targets.map((t) => t.file) }))
