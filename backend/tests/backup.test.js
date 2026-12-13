// Backup and restore (scripts/backup.js): the connection string stays out of arguments and logs, a restore refuses a
// database that already has data unless forced, and a real dump restores into a scratch database with the same counts and
// records. The round trip needs mongodump and mongorestore (MONGO_TOOLS_DIR or the PATH): without them it is skipped
// here and runs in the weekly workflow (.github/workflows/weekly.yml).
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { MongoClient } from 'mongodb'
import mongoose from 'mongoose'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { dbNameOf, dump, hasData, hostOf, redact, restore, tool } from '../scripts/backup.js'

const toolsPresent = ['mongodump', 'mongorestore'].every((n) => spawnSync(tool(n), ['--version']).status === 0)
let base
let client
const dir = mkdtempSync(join(tmpdir(), 'nimbus-bk-test-'))

beforeAll(async () => {
  const { host, port } = mongoose.connection
  base = `mongodb://${host}:${port}`
  client = new MongoClient(`${base}/?directConnection=true`)
  await client.connect()
})
afterAll(async () => {
  await client.close()
  rmSync(dir, { recursive: true, force: true })
})

const uriFor = (db) => `${base}/${db}?directConnection=true`

describe('the connection string', () => {
  it('shows only the host in messages, and the database it names', () => {
    const uri = 'mongodb+srv://admin:s3cret%21@cluster0.abc.mongodb.net/nimbus?retryWrites=true'
    expect(hostOf(uri)).toBe('cluster0.abc.mongodb.net')
    expect(hostOf(uri)).not.toMatch(/s3cret|admin/)
    expect(dbNameOf(uri)).toBe('nimbus')
    expect(hostOf('not a uri')).toBe('the configured server')
  })

  it('is scrubbed from a line a tool prints', () => {
    const uri = 'mongodb://admin:s3cret%21@h:27017/nimbus'
    expect(redact('connecting as admin with s3cret! ok', uri)).toBe('connecting as *** with *** ok')
  })

  it('a dump needs a database in it', async () => {
    await expect(dump('mongodb://h:27017/', dir, () => {})).rejects.toThrow(/must name the database/)
  })
})

describe('refusing a non-empty target', () => {
  it('hasData sees a document in any collection, and an empty database is empty', async () => {
    await client.db('bk_empty').createCollection('c')
    expect(await hasData(uriFor('bk_empty'), 'bk_empty')).toBe(false)
    await client.db('bk_full').collection('c').insertOne({ a: 1 })
    expect(await hasData(uriFor('bk_full'), 'bk_full')).toBe(true)
  })

  it('restore refuses a database with data unless --force, before it starts any tool', async () => {
    const previous = process.env.MONGO_TOOLS_DIR
    process.env.MONGO_TOOLS_DIR = join(dir, 'no-such-tools') // a tool that started would fail with ENOENT instead
    try {
      await expect(restore(uriFor('bk_full'), dir, { sourceDb: 'x', toDb: 'bk_full' }, () => {})).rejects.toThrow(
        'refusing to restore into "bk_full": it already has data (use --force to drop it first).',
      )
      await expect(restore(uriFor('bk_full'), dir, { sourceDb: 'x', toDb: '' }, () => {})).rejects.toThrow(/--to-db/)
      // forced, it gets as far as starting the tool (which is missing here)
      await expect(
        restore(uriFor('bk_full'), dir, { sourceDb: 'x', toDb: 'bk_full', force: true }, () => {}),
      ).rejects.toThrow(/ENOENT/)
    } finally {
      if (previous === undefined) delete process.env.MONGO_TOOLS_DIR
      else process.env.MONGO_TOOLS_DIR = previous
    }
  })
})

describe.skipIf(!toolsPresent)('a real dump and restore', () => {
  it('restores the same counts and records into a scratch database, and will not overwrite it again', async () => {
    const source = client.db('bk_source')
    await source
      .collection('leads')
      .insertMany(Array.from({ length: 250 }, (_, i) => ({ n: i, name: `Lead ${i}`, tags: ['a', 'b'] })))
    await source
      .collection('deals')
      .insertMany(Array.from({ length: 40 }, (_, i) => ({ n: i, value: i * 100, at: new Date(2026, 0, 1 + i) })))
    await source.collection('leads').createIndex({ n: 1 }, { unique: true })
    const lines = []
    const out = join(dir, 'dump')
    await dump(uriFor('bk_source'), out, (l) => lines.push(l))

    const target = 'bk_scratch'
    await restore(uriFor('bk_scratch'), out, { sourceDb: 'bk_source', toDb: target }, (l) => lines.push(l))

    const copy = client.db(target)
    expect(await copy.collection('leads').countDocuments()).toBe(250)
    expect(await copy.collection('deals').countDocuments()).toBe(40)
    const sample = await source.collection('deals').findOne({ n: 17 })
    expect(await copy.collection('deals').findOne({ n: 17 })).toEqual(sample)
    const indexes = (await copy.collection('leads').indexes()).map((i) => i.name)
    expect(indexes).toContain('n_1') // indexes come back with the data
    expect(await client.db('bk_source').collection('leads').countDocuments()).toBe(250) // the source is untouched

    await expect(restore(uriFor('bk_scratch'), out, { sourceDb: 'bk_source', toDb: target }, () => {})).rejects.toThrow(
      /already has data/,
    )
    await restore(uriFor('bk_scratch'), out, { sourceDb: 'bk_source', toDb: target, force: true }, () => {})
    expect(await copy.collection('leads').countDocuments()).toBe(250)
    expect(lines.join('\n')).not.toContain(base) // the URI is never printed, only the host
  }, 120_000)
})
