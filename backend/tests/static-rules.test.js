// Source-level rules the linter cannot say: no Mongoose `new: true` (deprecated; `returnDocument: 'after'` is the form).
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

function* sources(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) yield* sources(path)
    else if (name.endsWith('.js')) yield path
  }
}

describe('source rules', () => {
  it("no query option `new: true`: it is `returnDocument: 'after'`", () => {
    const offenders = ['src', 'scripts'].flatMap((dir) =>
      [...sources(join(import.meta.dirname, '..', dir))].filter((file) =>
        /\bnew:\s*true\b/.test(readFileSync(file, 'utf8')),
      ),
    )
    expect(offenders).toEqual([])
  })
})
