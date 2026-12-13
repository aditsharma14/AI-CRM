// Backup and restore with mongodump and mongorestore (MongoDB Database Tools).
//   BACKUP_MONGO_URI=... node scripts/backup.js dump    --out <dir>
//   RESTORE_MONGO_URI=... node scripts/backup.js restore --from <dir> --to-db <scratch name> [--force]
// The connection string comes from the ENVIRONMENT ONLY: never an argument (it would show in `ps` and shell history)
// and never a log line (only the host is printed). It reaches the tools through a temporary 0600 config file that is
// deleted when they exit. A restore goes into a scratch database and refuses one that already has data unless --force.
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { MongoClient } from 'mongodb'

/** The host of a connection string, for messages: no user, password, query or path. */
export function hostOf(uri) {
  try {
    return new URL(uri).host
  } catch {
    return 'the configured server'
  }
}

/** The database a connection string names (its path), or '' when it names none. */
export function dbNameOf(uri) {
  return decodeURIComponent(new URL(uri).pathname.replace(/^\//, ''))
}

/** Where the tools are: `MONGO_TOOLS_DIR`, else the PATH. */
export function tool(name) {
  const dir = process.env.MONGO_TOOLS_DIR
  const exe = process.platform === 'win32' ? `${name}.exe` : name
  return dir ? join(dir, exe) : exe
}

/** Runs a tool with the URI in a temporary config file; resolves with its exit code. Output goes to `onLine`. */
export async function runTool(name, uri, args, onLine = () => {}) {
  const dir = mkdtempSync(join(tmpdir(), 'nimbus-bk-'))
  const config = join(dir, 'tool.yml')
  writeFileSync(config, `uri: ${JSON.stringify(uri)}\n`, { mode: 0o600 })
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(tool(name), [`--config=${config}`, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
      const forward = (chunk) => String(chunk).split(/\r?\n/).filter(Boolean).forEach(onLine)
      child.stdout.on('data', forward)
      child.stderr.on('data', forward)
      child.on('error', reject)
      child.on('close', resolve)
    })
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** True when the database has any collection holding a document. */
export async function hasData(uri, dbName) {
  const client = new MongoClient(uri)
  try {
    const db = client.db(dbName)
    for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
      if (await db.collection(name).findOne({}, { projection: { _id: 1 } })) return true
    }
    return false
  } finally {
    await client.close()
  }
}

/** Dumps the database the URI names into `outDir`. */
export async function dump(uri, outDir, log = console.log) {
  if (!dbNameOf(uri)) throw new Error('BACKUP_MONGO_URI must name the database (…/nimbus?…).')
  log(`dump: ${hostOf(uri)} -> ${outDir}`)
  const code = await runTool('mongodump', uri, [`--out=${outDir}`], (line) => log(`  ${redact(line, uri)}`))
  if (code !== 0) throw new Error(`mongodump failed (exit ${code})`)
}

/**
 * Restores a dump into `toDb` on the server the URI names. A scratch database, never the source by accident: the
 * target must be empty unless `force` (which drops what is there first).
 */
export async function restore(uri, fromDir, { sourceDb, toDb, force = false }, log = console.log) {
  if (!toDb) throw new Error('--to-db is required: restore goes into a named scratch database.')
  if (!force && (await hasData(uri, toDb))) {
    throw new Error(`refusing to restore into "${toDb}": it already has data (use --force to drop it first).`)
  }
  log(`restore: ${fromDir} (${sourceDb}) -> ${hostOf(uri)}/${toDb}`)
  const args = [`--dir=${fromDir}`, `--nsFrom=${sourceDb}.*`, `--nsTo=${toDb}.*`, '--nsInclude', `${sourceDb}.*`]
  if (force) args.push('--drop')
  // The URI's own database would make mongorestore read the dump as a single database (--db, deprecated): namespaces do the mapping.
  const server = new URL(uri)
  server.pathname = '/'
  const code = await runTool('mongorestore', server.toString(), args, (line) => log(`  ${redact(line, uri)}`))
  if (code !== 0) throw new Error(`mongorestore failed (exit ${code})`)
}

/** Belt and braces: if a tool ever echoed the URI, the credentials do not reach the log. */
export function redact(line, uri) {
  try {
    const { username, password } = new URL(uri)
    let out = line
    for (const secret of [username, password].filter(Boolean)) out = out.split(decodeURIComponent(secret)).join('***')
    return out
  } catch {
    return line
  }
}

function option(argv, name) {
  const i = argv.indexOf(name)
  return i >= 0 ? argv[i + 1] : undefined
}

async function main(argv) {
  const [command] = argv
  if (command === 'dump') {
    const uri = process.env.BACKUP_MONGO_URI
    const out = option(argv, '--out')
    if (!uri || !out) throw new Error('usage: BACKUP_MONGO_URI=… node scripts/backup.js dump --out <dir>')
    await dump(uri, out)
  } else if (command === 'restore') {
    const uri = process.env.RESTORE_MONGO_URI
    const from = option(argv, '--from')
    const toDb = option(argv, '--to-db')
    const sourceDb =
      option(argv, '--source-db') ?? (process.env.BACKUP_MONGO_URI ? dbNameOf(process.env.BACKUP_MONGO_URI) : '')
    if (!uri || !from || !sourceDb) {
      throw new Error(
        'usage: RESTORE_MONGO_URI=… node scripts/backup.js restore --from <dir> --source-db <name> --to-db <scratch> [--force]',
      )
    }
    await restore(uri, from, { sourceDb, toDb, force: argv.includes('--force') })
  } else {
    throw new Error('usage: node scripts/backup.js dump|restore (see the header of this file)')
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((err) => {
    console.error(err instanceof Error ? err.message : err)
    process.exit(1)
  })
}
