// The table of every stored reference against what removes the thing it points at (ADR 0040): each cell is one test. A cell
// says what the reference does when its target goes: it MOVES to a member who stays, is CLEARED or PULLED, goes with its
// parent (REMOVED), or is KEPT as history with the name stored. A new reference in the audit script that is not in the table
// fails the completeness test, so nobody adds one without deciding.
import mongoose from 'mongoose'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { auditReferences, REFERENCES } from '../scripts/audit-references.js'
import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import Organization from '../src/models/Organization.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
/** [reference, event, outcome]. The event is what removes the target. */
const CELLS = [
  ['leads.ownerId', 'member removed', 'moved'],
  ['deals.ownerId', 'member removed', 'moved'],
  ['contacts.ownerId', 'member removed', 'moved'],
  ['companies.ownerId', 'member removed', 'moved'],
  ['activities.assigneeId', 'member removed', 'moved'],
  ['organizations.teams.memberIds', 'member removed', 'pulled'],
  ['notes.authorId', 'member removed', 'kept'],
  ['logs.userId', 'member removed', 'kept'],
  ['leads.companyId', 'company deleted', 'cleared'],
  ['contacts.companyId', 'company deleted', 'cleared'],
  ['deals.companyId', 'company deleted', 'cleared'],
  ['deals.contactIds', 'contact deleted', 'pulled'],
  ['leads.convertedToDealId', 'deal deleted', 'cleared'],
  ['deals.convertedFromLeadId', 'lead deleted', 'cleared'],
  ['notes.entityId', 'parent deleted', 'removed'],
  ['activities.linkedTo.entityId', 'parent deleted', 'removed'],
  ['logs.entityId', 'parent deleted', 'kept'],
]
/** References no removal or delete can break: the org, or a user who cannot be removed. */
const NEVER_BROKEN = ['organizations.ownerId']

const ref = (key) => REFERENCES.find((r) => `${r.from}.${r.field}` === key)

describe('the reference table is complete', () => {
  it('every reference the audit script checks has a cell, or is one nothing can break', () => {
    const covered = new Set([...CELLS.map(([key]) => key), ...NEVER_BROKEN])
    const missing = REFERENCES.filter((r) => r.field !== 'orgId' && !covered.has(`${r.from}.${r.field}`)).map(
      (r) => `${r.from}.${r.field}`,
    )
    expect(missing).toEqual([])
  })
  it('and every cell names a reference that exists', () => {
    for (const [key] of CELLS) expect(ref(key), key).toBeDefined()
  })
})

/** One org in which every reference points at the thing that is about to go. */
async function world() {
  const ctx = await seedOrg('Table')
  const { org, users } = ctx
  const orgId = org._id
  const leaver = users.member._id
  const owner = users.owner._id
  await Organization.updateOne(
    { _id: orgId },
    { ownerId: owner, $push: { teams: { name: 'T', memberIds: [leaver, owner] } } },
  )
  const company = await Company.create({ orgId, name: 'Co', ownerId: leaver })
  const contact = await Contact.create({ orgId, name: 'C', ownerId: leaver, companyId: company._id })
  const lead = await Lead.create({ orgId, name: 'L', ownerId: leaver, companyId: company._id })
  const deal = await Deal.create({
    orgId,
    title: 'D',
    value: 1,
    currency: 'USD',
    stageKey: 'new',
    ownerId: leaver,
    companyId: company._id,
    contactIds: [contact._id],
  })
  const task = await Activity.create({
    orgId,
    type: 'task',
    title: 'T',
    assigneeId: leaver,
    linkedTo: { entityType: 'deal', entityId: deal._id },
  })
  const note = await Note.create({ orgId, entityType: 'deal', entityId: deal._id, body: 'n', authorId: leaver })
  await ActivityLog.create({
    orgId,
    userId: leaver,
    action: 'create',
    entityType: 'deal',
    entityId: deal._id,
    message: 'made',
  })
  return { ...ctx, ids: { company, contact, lead, deal, task, note } }
}
const as = (ctx) => bearer(ctx.tokens.owner)
/** The events, by the API a person would use. `convert` first, so a lead and a deal point at each other. */
const EVENTS = {
  'member removed': (ctx) => request(app).delete(`${api}/org/members/${ctx.users.member._id}`).set(as(ctx)),
  'company deleted': (ctx) => request(app).delete(`${api}/companies/${ctx.ids.company._id}`).set(as(ctx)),
  'contact deleted': (ctx) => request(app).delete(`${api}/contacts/${ctx.ids.contact._id}`).set(as(ctx)),
  'deal deleted': (ctx) => request(app).delete(`${api}/deals/${ctx.converted}`).set(as(ctx)),
  'lead deleted': (ctx) => request(app).delete(`${api}/leads/${ctx.ids.lead._id}`).set(as(ctx)),
  'parent deleted': (ctx) => request(app).delete(`${api}/deals/${ctx.ids.deal._id}`).set(as(ctx)),
}

describe('what happens to each reference when its target goes', () => {
  it.each(CELLS)('%s when %s: %s', async (key, event, outcome) => {
    const ctx = await world()
    if (event === 'deal deleted' || event === 'lead deleted') {
      const converted = await request(app).post(`${api}/leads/${ctx.ids.lead._id}/convert`).set(as(ctx)).send({})
      expect(converted.status).toBe(201)
      ctx.converted = converted.body.data._id
    }
    expect((await EVENTS[event](ctx)).status, `${event}`).toBe(200)
    const row = (await auditReferences(mongoose.connection.db)).find((r) => `${r.from}.${r.field}` === key)
    if (outcome === 'kept') {
      // History: the id may stay, but the name is stored so the screen can still say who or what it was.
      if (key === 'notes.authorId')
        expect((await Note.findById(ctx.ids.note._id).lean()).authorName).toBe(ctx.users.member.name)
      if (key === 'logs.userId')
        expect((await ActivityLog.findOne({ orgId: ctx.org._id, userId: ctx.users.member._id }).lean()).userName).toBe(
          ctx.users.member.name,
        )
      if (key === 'logs.entityId')
        expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, entityId: ctx.ids.deal._id })).toBeGreaterThan(0)
      return
    }
    expect(row.dangling, `${key} has ${row.dangling} dangling after ${event}: ${row.examples.join(', ')}`).toBe(0)
    if (outcome === 'moved') {
      const doc = await mongoose.connection.db
        .collection(row.from)
        .findOne({ orgId: ctx.org._id, [row.field]: ctx.users.owner._id })
      expect(doc, `${key} now names the member who removed them`).not.toBeNull()
    }
    if (outcome === 'removed') {
      const left = await mongoose.connection.db.collection(row.from).countDocuments({ orgId: ctx.org._id })
      expect(left).toBe(0)
    }
  })
})
