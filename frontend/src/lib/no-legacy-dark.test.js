// @vitest-environment node
// The tokens switch themes (src/styles/tokens.css), so no source file writes a `dark:` variant or a `*-dark` colour,
// and the Tailwind config has no `dark` colour keys left to name. A page that does is reading a hex that isn't there.
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import tailwindConfig from '../../tailwind.config.js'

const SRC = fileURLToPath(new URL('..', import.meta.url))

/** Every non-test .js/.jsx file under src/. */
function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.jsx?$/.test(name) && !/\.test\./.test(name) ? [path] : []
  })
}

describe('legacy dark-theme classes', () => {
  it('no source file uses a dark: variant or a *-dark colour', () => {
    const offenders = sources(SRC).flatMap((file) =>
      readFileSync(file, 'utf8')
        .split('\n')
        .flatMap((line, i) => (/\bdark:|[\w-]+-dark\b/.test(line) ? [`${file.slice(SRC.length)}:${i + 1}`] : [])),
    )
    expect(offenders).toEqual([])
  })

  it('the Tailwind config has no dark colour keys', () => {
    const colors = tailwindConfig.theme?.extend?.colors ?? {}
    const withDark = Object.entries(colors).filter(([, v]) => typeof v === 'object' && v !== null && 'dark' in v)
    expect(withDark.map(([name]) => name)).toEqual([])
  })
})
