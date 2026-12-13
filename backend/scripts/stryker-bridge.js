// Vitest globalSetup for the mutation run only. Stryker tests a COPY of backend/ in backend/.stryker-tmp/sandbox-*, and one
// test reads ../../contracts from its own folder, which is the repository root in the real tree but .stryker-tmp in the copy.
// This puts the repository's contracts/ where the copy expects it. A no-op anywhere else.
import { cpSync, existsSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'

export default function setup() {
  const cwd = process.cwd()
  if (!cwd.includes(`${sep}.stryker-tmp${sep}`)) return
  const stryker = cwd.slice(0, cwd.indexOf(`${sep}.stryker-tmp${sep}`) + `${sep}.stryker-tmp`.length)
  const root = resolve(dirname(stryker), '..')
  for (const name of ['contracts']) {
    if (!existsSync(join(stryker, name))) cpSync(join(root, name), join(stryker, name), { recursive: true })
  }
}
