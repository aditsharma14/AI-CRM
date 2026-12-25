// scripts/backfill-dangling-references.js: records left by removals and deletes made before they cleaned up after themselves
// (plan 80 D6-D9, ADR 0040). Orphaned owners go to the org's owner, dead company, contact and conversion ids are cleared, dead
// team members are pulled. Dry run by default, idempotent, never touches a reference that is fine, never another org.
import mongoose from 'mongoose'
import { describe, expect, it } from 'vitest'

import { auditReferences } from '../scripts/audit-references.js'
import { backfillDanglingReferences } from '../scripts/backfill-dangling-references.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Organization from '../src/models/Organization.js'
import { seedOrg } from './helpers.js'

const oid = mongoose.Types.ObjectId
const gone = () => new oid()

async function brokenOrg() {
  const ctx = await seedOrg('Dangling')
  const { org, users } = ctx
  await Organization.updateOne({ _id: org._id }, { ownerId: users.owner._id })
  const goneUser = gone()
  const goneCompany = gone()
  const goneContact = gone()
  const raw = (Model, doc) => Model.collection.insertOne({ _id: new oid(), orgId: org._id, ...doc })
  const lead = await raw(Lead, { name: 'L', ownerId: goneUser, companyId: goneCompany })
  const deal = await raw(Deal, {
    title: 'D',
    value: 1,
    currency: 'USD',
    stageKey: 'new',
    ownerId: goneUser,
    companyId: goneCompany,
    contactIds: [goneContact],
    convertedFromLeadId: gone(),
  })
  const contact = await raw(Contact, { name: 'C', ownerId: users.member._id, companyId: goneCompany })
  const company = await raw(Company, { name: 'Co', ownerId: goneUser })
  const task = await raw(Activity, { type: 'task', title: 'T', assigneeId: goneUser })
  await Organization.updateOne(
    { _id: org._id },
    { $push: { teams: { name: 'T', memberIds: [goneUser, users.manager._id] } } },
  )
  const fine = await raw(Lead, { name: 'Fine', ownerId: users.member._id })
  return { ...ctx, ids: { lead, deal, contact, company, task, fine }, goneUser }
}
const snapshot = async (ctx) =>
  JSON.stringify([
    await Lead.collection.find({ orgId: ctx.org._id }).sort({ _id: 1 }).toArray(),
    await Deal.collection.find({ orgId: ctx.org._id }).sort({ _id: 1 }).toArray(),
    await Organization.collection.findOne({ _id: ctx.org._id }),
  ])

describe('backfill-dangling-references', () => {
  it('a dry run counts and writes nothing', async () => {
    const ctx = await brokenOrg()
    const before = await snapshot(ctx)
    const r = await backfillDanglingReferences()
    expect(r.apply).toBe(false)
    expect(r.total).toBeGreaterThan(0)
    expect(await snapshot(ctx)).toBe(before)
  })

  it('apply gives orphaned owners to the org owner, clears dead ids, pulls dead team members, and leaves the fine ones', async () => {
    const ctx = await brokenOrg()
    await backfillDanglingReferences({ apply: true })
    const owner = String(ctx.users.owner._id)
    for (const [Model, key, field] of [
      [Lead, 'lead', 'ownerId'],
      [Deal, 'deal', 'ownerId'],
      [Company, 'company', 'ownerId'],
      [Activity, 'task', 'assigneeId'],
    ])
      expect(String((await Model.collection.findOne({ _id: ctx.ids[key].insertedId }))[field]), key).toBe(owner)
    expect((await Lead.collection.findOne({ _id: ctx.ids.lead.insertedId })).companyId).toBeUndefined()
    expect((await Contact.collection.findOne({ _id: ctx.ids.contact.insertedId })).companyId).toBeUndefined()
    const deal = await Deal.collection.findOne({ _id: ctx.ids.deal.insertedId })
    expect(deal.companyId).toBeUndefined()
    expect(deal.contactIds).toEqual([])
    expect(deal.convertedFromLeadId).toBeUndefined()
    expect((await Organization.collection.findOne({ _id: ctx.org._id })).teams[0].memberIds.map(String)).toEqual([
      String(ctx.users.manager._id),
    ])
    expect(String((await Lead.collection.findOne({ _id: ctx.ids.fine.insertedId })).ownerId)).toBe(
      String(ctx.users.member._id),
    )
    const dangling = (await auditReferences(mongoose.connection.db)).filter(
      (r) => r.from !== 'logs' && r.from !== 'notes' && r.dangling > 0,
    )
    expect(dangling).toEqual([])
  })

  it('run again it changes nothing', async () => {
    const ctx = await brokenOrg()
    const first = await backfillDanglingReferences({ apply: true })
    const after = await snapshot(ctx)
    const leftovers = (await auditReferences(mongoose.connection.db))
      .filter((x) => x.dangling > 0)
      .map((x) => `${x.from}.${x.field} ${x.examples.join(' ')}`)
    const again = await backfillDanglingReferences({ apply: true })
    expect(again, JSON.stringify({ first, again, leftovers })).toMatchObject({ total: 0 })
    expect(await snapshot(ctx)).toBe(after)
  })
})
