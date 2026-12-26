// The services behind "a member leaves" and "a record is deleted", tested below the API: every write is inside the caller's
// transaction (a failure rolls all of it back), nothing crosses an org, and the audit words are exact. Written for the
// stage 7 mutation survivors of memberRemovalService, ownedRecordsService and referenceCleanupService.
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import Organization from '../src/models/Organization.js'
import RevokedUser from '../src/models/RevokedUser.js'
import User from '../src/models/User.js'
import { countOwned, describeMoved, lockNewOwner, reassignOwned } from '../src/services/ownedRecordsService.js'
import { linkCounts, unlinkReferences } from '../src/services/referenceCleanupService.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1'
const rollback = async (work) => {
  await expect(
    User.db.transaction(async (session) => {
      await work(session)
      throw new Error('undo')
    }),
  ).rejects.toThrow('undo')
}

describe('unlinkReferences', () => {
  async function plant() {
    const a = await seedOrg('Unlink A')
    const b = await seedOrg('Unlink B')
    const company = await makeRecord('companies', a.org, a.users.owner)
    const contact = await makeRecord('contacts', a.org, a.users.owner)
    const lead = await makeRecord('leads', a.org, a.users.owner)
    const deal = await makeRecord('deals', a.org, a.users.owner)
    // Another org's records that (wrongly) carry this org's ids: the org filter is the second wall.
    const alien = {
      lead: await Lead.create({
        orgId: b.org._id,
        name: 'x',
        ownerId: b.users.owner._id,
        companyId: company._id,
        convertedToDealId: deal._id,
      }),
      contact: await Contact.create({
        orgId: b.org._id,
        name: 'x',
        ownerId: b.users.owner._id,
        companyId: company._id,
      }),
      deal: await Deal.create({
        orgId: b.org._id,
        title: 'x',
        value: 1,
        currency: 'USD',
        stageKey: 'new',
        ownerId: b.users.owner._id,
        companyId: company._id,
        contactIds: [contact._id],
        convertedFromLeadId: lead._id,
      }),
    }
    await Lead.updateOne({ _id: lead._id }, { companyId: company._id, convertedToDealId: deal._id })
    await Contact.updateOne({ _id: contact._id }, { companyId: company._id })
    await Deal.updateOne(
      { _id: deal._id },
      { companyId: company._id, contactIds: [contact._id], convertedFromLeadId: lead._id },
    )
    return { a, company, contact, lead, deal, alien }
  }

  it('a company: leads, contacts and deals stop pointing at it, in this org only, and the counts say so', async () => {
    const { a, company, lead, contact, deal, alien } = await plant()
    expect(await linkCounts(a.org._id, 'company', String(company._id))).toEqual({ leads: 1, contacts: 1, deals: 1 })
    const out = await User.db.transaction((s) => unlinkReferences(a.org._id, 'company', company._id, s))
    expect(out).toEqual({ leads: 1, contacts: 1, deals: 1 })
    for (const [model, doc] of [
      [Lead, lead],
      [Contact, contact],
      [Deal, deal],
    ])
      expect((await model.findById(doc._id)).companyId).toBeFalsy()
    expect(String((await Lead.findById(alien.lead._id)).companyId)).toBe(String(company._id))
    expect(String((await Contact.findById(alien.contact._id)).companyId)).toBe(String(company._id))
    expect(String((await Deal.findById(alien.deal._id)).companyId)).toBe(String(company._id))
  })

  it('a contact: only deals that list it lose it, in this org only', async () => {
    const { a, contact, deal, alien } = await plant()
    expect(await linkCounts(a.org._id, 'contact', String(contact._id))).toEqual({ deals: 1 })
    expect(await User.db.transaction((s) => unlinkReferences(a.org._id, 'contact', contact._id, s))).toEqual({
      deals: 1,
    })
    expect((await Deal.findById(deal._id)).contactIds).toHaveLength(0)
    expect((await Deal.findById(alien.deal._id)).contactIds).toHaveLength(1)
  })

  it('a deal: leads converted to it forget it; a lead: deals converted from it forget it; each in this org only', async () => {
    const { a, deal, lead, alien } = await plant()
    expect(await User.db.transaction((s) => unlinkReferences(a.org._id, 'deal', deal._id, s))).toEqual({ leads: 1 })
    expect((await Lead.findById(alien.lead._id)).convertedToDealId).toBeTruthy()
    expect((await Deal.findById(deal._id)).convertedFromLeadId).toBeTruthy()
    expect(await User.db.transaction((s) => unlinkReferences(a.org._id, 'lead', lead._id, s))).toEqual({ deals: 1 })
    expect((await Deal.findById(alien.deal._id)).convertedFromLeadId).toBeTruthy()
    expect((await Deal.findById(deal._id)).convertedFromLeadId).toBeFalsy()
  })

  it.each(['company', 'contact', 'deal', 'lead'])('a %s unlink rolls back with the transaction', async (type) => {
    const p = await plant()
    const id = { company: p.company, contact: p.contact, deal: p.deal, lead: p.lead }[type]._id
    await rollback((s) => unlinkReferences(p.a.org._id, type, id, s))
    expect(String((await Lead.findById(p.lead._id)).companyId)).toBe(String(p.company._id))
    expect(String((await Deal.findById(p.deal._id)).companyId)).toBe(String(p.company._id))
    expect((await Deal.findById(p.deal._id)).contactIds).toHaveLength(1)
    expect((await Lead.findById(p.lead._id)).convertedToDealId).toBeTruthy()
    expect((await Deal.findById(p.deal._id)).convertedFromLeadId).toBeTruthy()
  })
})

describe('ownedRecordsService', () => {
  it('countOwned counts each type for this org only', async () => {
    const a = await seedOrg('Owned A')
    const b = await seedOrg('Owned B')
    const who = a.users.member
    await makeRecord('leads', a.org, who)
    await makeRecord('deals', a.org, who)
    await makeRecord('deals', a.org, who)
    await makeRecord('activities', a.org, who)
    // The same user id on a record of another org does not count.
    await Lead.create({ orgId: b.org._id, name: 'x', ownerId: who._id })
    expect(await countOwned(a.org._id, who._id)).toEqual({
      leads: 1,
      deals: 2,
      contacts: 0,
      companies: 0,
      activities: 1,
    })
  })

  it('lockNewOwner: not the removed member, not another org, not unknown; writes the row and gives the name', async () => {
    const a = await seedOrg('Lock A')
    const b = await seedOrg('Lock B')
    const err = async (target) =>
      lockNewOwner(a.org._id, String(a.users.member._id), String(target), undefined).catch((e) => e)
    for (const bad of [a.users.member._id, b.users.owner._id, '64b7f0f0f0f0f0f0f0f0f0f0']) {
      const e = await err(bad)
      expect(e).toMatchObject({
        status: 400,
        code: 'INVALID_OWNER',
        message: 'The new owner must be another member of your organization.',
      })
    }
    const before = (await User.findById(a.users.manager._id)).updatedAt
    await new Promise((r) => setTimeout(r, 15))
    expect(await lockNewOwner(a.org._id, String(a.users.member._id), String(a.users.manager._id), undefined)).toBe(
      a.users.manager.name,
    )
    expect((await User.findById(a.users.manager._id)).updatedAt.getTime()).toBeGreaterThan(before.getTime())
  })

  it('reassignOwned moves each type in this org only, leaves the team seats, counts, and rolls back as one', async () => {
    const a = await seedOrg('Move A')
    const b = await seedOrg('Move B')
    const from = a.users.member
    const to = a.users.manager
    const ids = {}
    for (const r of ['leads', 'deals', 'contacts', 'companies', 'activities'])
      ids[r] = (await makeRecord(r, a.org, from))._id
    const alien = await Lead.create({ orgId: b.org._id, name: 'x', ownerId: from._id })
    await Organization.updateOne(
      { _id: a.org._id },
      { $set: { teams: [{ name: 'T', memberIds: [from._id, to._id] }] } },
    )
    await rollback((s) => reassignOwned(a.org._id, from._id, to._id, s))
    expect(String((await Lead.findById(ids.leads)).ownerId)).toBe(String(from._id))
    expect((await Organization.findById(a.org._id)).teams[0].memberIds).toHaveLength(2)
    const moved = await User.db.transaction((s) => reassignOwned(a.org._id, from._id, to._id, s))
    expect(moved).toEqual({ leads: 1, deals: 1, contacts: 1, companies: 1, activities: 1, teams: 1 })
    expect(String((await Activity.findById(ids.activities)).assigneeId)).toBe(String(to._id))
    expect(String((await Company.findById(ids.companies)).ownerId)).toBe(String(to._id))
    expect(String((await Lead.findById(alien._id)).ownerId)).toBe(String(from._id))
    expect((await Organization.findById(a.org._id)).teams[0].memberIds.map(String)).toEqual([String(to._id)])
  })

  it('describeMoved words each count: singular, plural, tasks for activities, nothing for none', () => {
    const zero = { leads: 0, deals: 0, contacts: 0, companies: 0, activities: 0 }
    expect(describeMoved(zero)).toBe('')
    expect(describeMoved({ ...zero, leads: 1 })).toBe('moved 1 lead')
    expect(describeMoved({ ...zero, leads: 2, activities: 1, companies: 3 })).toBe('moved 2 leads, 3 companies, 1 task')
    expect(describeMoved({ ...zero, deals: 1, contacts: 1, activities: 4 })).toBe('moved 1 deal, 1 contact, 4 tasks')
  })
})

describe('removeMember: one transaction and exact words', () => {
  it('writes the audit entry in the transaction and says who got the records', async () => {
    const { org, users, tokens } = await seedOrg('Remove words')
    await makeRecord('leads', org, users.member)
    await makeRecord('leads', org, users.member)
    await makeRecord('activities', org, users.member)
    const res = await request(app)
      .delete(`${api}/org/members/${users.member._id}?reassignTo=${users.manager._id}`)
      .set(bearer(tokens.owner))
    expect(res.status).toBe(200)
    const entry = await ActivityLog.findOne({ orgId: org._id, action: 'member_remove' })
    expect(entry.message).toBe(`Removed ${users.member.name} (member); moved 2 leads, 1 task to ${users.manager.name}`)
    const none = await seedOrg('Remove plain')
    await request(app).delete(`${api}/org/members/${none.users.member._id}`).set(bearer(none.tokens.owner))
    expect((await ActivityLog.findOne({ orgId: none.org._id, action: 'member_remove' })).message).toBe(
      `Removed ${none.users.member.name} (member)`,
    )
  })

  it('refuses to remove yourself in words, and gives the not-found words for the org owner', async () => {
    const { users, tokens } = await seedOrg('Remove refusals')
    const self = await request(app).delete(`${api}/org/members/${users.admin._id}`).set(bearer(tokens.admin))
    expect(self.status).toBe(403)
    expect(self.body.error.message).toMatch(/remove yourself/)
    const owner = await request(app).delete(`${api}/org/members/${users.owner._id}`).set(bearer(tokens.admin))
    expect(owner.status).toBe(404)
    expect(owner.body.error.message).toBe('Member not found, or you tried to remove the org owner.')
  })

  it('a failure at the last write undoes the user, the names kept, the revocation and the moved records', async () => {
    const { org, users, tokens } = await seedOrg('Remove atomic')
    const lead = await makeRecord('leads', org, users.member)
    await ActivityLog.create({
      orgId: org._id,
      userId: users.member._id,
      action: 'x',
      entityType: 'lead',
      message: 'x',
    })
    await Note.create({ orgId: org._id, entityType: 'lead', entityId: lead._id, body: 'n', authorId: users.member._id })
    const real = ActivityLog.create.bind(ActivityLog)
    // The audit write itself succeeds, then the transaction fails: nothing, the entry included, may survive.
    const spy = vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
      await real(...args)
      throw new Error('boom after the audit entry')
    })
    try {
      const res = await request(app).delete(`${api}/org/members/${users.member._id}`).set(bearer(tokens.owner))
      expect(res.status).toBe(500)
    } finally {
      spy.mockRestore()
    }
    expect(await User.exists({ _id: users.member._id })).toBeTruthy()
    expect(String((await Lead.findById(lead._id)).ownerId)).toBe(String(users.member._id))
    expect(await RevokedUser.exists({ userId: users.member._id })).toBeFalsy()
    expect(await ActivityLog.exists({ orgId: org._id, action: 'member_remove' })).toBeFalsy()
    expect((await ActivityLog.findOne({ orgId: org._id, action: 'x' })).userName).toBeFalsy()
    expect((await Note.findOne({ orgId: org._id, authorId: users.member._id })).authorName).toBeFalsy()
  })
})

describe('removeDependents', () => {
  it('counts what it removed, sees notes written earlier in the same transaction, and keeps other orgs', async () => {
    const a = await seedOrg('Dependents A')
    const b = await seedOrg('Dependents B')
    const lead = await makeRecord('leads', a.org, a.users.owner)
    const other = await Note.create({
      orgId: b.org._id,
      entityType: 'lead',
      entityId: lead._id,
      body: 'alien',
      authorId: b.users.owner._id,
    })
    const { removeDependents } = await import('../src/services/dependentsService.js')
    const out = await User.db.transaction(async (session) => {
      await Note.create(
        [{ orgId: a.org._id, entityType: 'lead', entityId: lead._id, body: 'in flight', authorId: a.users.owner._id }],
        { session },
      )
      return removeDependents(a.org._id, 'lead', lead._id, session)
    })
    expect(out).toEqual({ notes: 1, activities: 0, unlinked: { deals: 0 } })
    expect(await Note.countDocuments({ orgId: a.org._id, entityId: lead._id })).toBe(0)
    expect(await Note.exists({ _id: other._id })).toBeTruthy()
  })
})

describe('removeMember keeps names for the removed member only', () => {
  it('other members and other orgs keep their audit entries and notes untouched', async () => {
    const a = await seedOrg('Names A')
    const b = await seedOrg('Names B')
    const lead = await makeRecord('leads', a.org, a.users.owner)
    const entry = (org, user) =>
      ActivityLog.create({ orgId: org._id, userId: user._id, action: 'x', entityType: 'lead', message: 'x' })
    const note = (org, user) =>
      Note.create({ orgId: org._id, entityType: 'lead', entityId: lead._id, body: 'n', authorId: user._id })
    const mine = await entry(a.org, a.users.member)
    const bystander = await entry(a.org, a.users.manager)
    const alien = await entry(b.org, a.users.member)
    const myNote = await note(a.org, a.users.member)
    const otherNote = await note(a.org, a.users.manager)
    const alienNote = await note(b.org, a.users.member)
    const res = await request(app).delete(`${api}/org/members/${a.users.member._id}`).set(bearer(a.tokens.owner))
    expect(res.status).toBe(200)
    expect((await ActivityLog.findById(mine._id)).userName).toBe(a.users.member.name)
    expect((await ActivityLog.findById(bystander._id)).userName).toBeFalsy()
    expect((await ActivityLog.findById(alien._id)).userName).toBeFalsy()
    expect((await Note.findById(myNote._id)).authorName).toBe(a.users.member.name)
    expect((await Note.findById(otherNote._id)).authorName).toBeFalsy()
    expect((await Note.findById(alienNote._id)).authorName).toBeFalsy()
  })
})
