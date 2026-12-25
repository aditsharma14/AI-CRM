// scripts/sync-indexes.js on a database from before S1.9: the old global text index blocks the org-prefixed one (one
// text index per collection); the dry run reports it and --apply replaces it.
import { beforeAll, describe, expect, it } from 'vitest'

import { apply, diff, MODELS } from '../scripts/sync-indexes.js'
import { Lead } from '../src/models/CRM.js'

beforeAll(async () => {
  for (const model of MODELS) await model.syncIndexes()
  // What a pre-S1.9 database has: the unscoped text index, so the new one can't be built.
  await Lead.collection.dropIndex('orgId_1_name_text_email_text')
  await Lead.collection.createIndex({ name: 'text', email: 'text' })
})

describe('sync-indexes', () => {
  it('the new text index cannot be built beside the old one', async () => {
    await expect(Lead.collection.createIndex({ orgId: 1, name: 'text', email: 'text' })).rejects.toThrow()
  })

  it('the dry run reports the old text index to drop and the new one to create, and changes nothing', async () => {
    const changes = await diff()
    const leads = changes.find((c) => c.collection === 'leads')
    expect(leads.toDrop).toEqual(['name_text_email_text'])
    expect(leads.toCreate).toEqual([expect.objectContaining({ orgId: 1, name: 'text', email: 'text' })])
    expect(changes.filter((c) => c.collection !== 'leads')).toEqual([])
    expect(await Lead.collection.indexExists('name_text_email_text')).toBe(true)
  })

  it('apply makes the indexes match the models', async () => {
    await apply()
    expect(await diff()).toEqual([])
    expect(await Lead.collection.indexExists('orgId_1_name_text_email_text')).toBe(true)
  })
})

// S2.3: the two deal sum indexes gained `currency`, so the dashboard can group by it from the index alone. A database
// built before still has the old ones; --apply drops them and builds the new ones.
describe('sync-indexes after the currency indexes', () => {
  const OLD = [
    ['orgId_1_stageKey_1_value_1', { orgId: 1, stageKey: 1, value: 1 }],
    ['orgId_1_status_1_value_1', { orgId: 1, status: 1, value: 1 }],
  ]

  it('--apply drops the two old deal indexes and builds the new ones', async () => {
    const { default: Deal } = await import('../src/models/Deal.js')
    await Deal.collection.dropIndex('orgId_1_stageKey_1_currency_1_valueMinor_1')
    await Deal.collection.dropIndex('orgId_1_status_1_currency_1_valueMinor_1')
    for (const [, spec] of OLD) await Deal.collection.createIndex(spec)

    const deals = (await diff()).find((c) => c.collection === 'deals')
    expect(deals.toDrop.sort()).toEqual(OLD.map(([name]) => name).sort())
    expect(deals.toCreate).toHaveLength(2)

    await apply()
    expect(await diff()).toEqual([])
    for (const [name] of OLD) expect(await Deal.collection.indexExists(name)).toBe(false)
    expect(await Deal.collection.indexExists('orgId_1_stageKey_1_currency_1_valueMinor_1')).toBe(true)
    expect(await Deal.collection.indexExists('orgId_1_status_1_currency_1_valueMinor_1')).toBe(true)
  })
})
