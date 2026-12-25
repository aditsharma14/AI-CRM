// Two requests that overlap must end as if one ran first (plan 80 review of stage 2, ADR 0040 "overlap" column). A save that
// reads its references or its owner while a delete or a removal commits has to conflict with it, not pass it unseen.
// Each case holds the save inside its own transaction (at the first audit-entry write, after its reads and locks), runs the
// delete or the removal to completion pressure, then lets the save go on, so the order is the same on every run. The last
// describe runs the same pairs without a hold, 45 rounds in a random order.
import mongoose from 'mongoose'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import ImportJob from '../src/models/ImportJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import Organization from '../src/models/Organization.js'
import User from '../src/models/User.js'
import { drain } from '../src/services/importService.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
afterEach(() => vi.restoreAllMocks())

/** Holds the first audit-entry write (inside the save's transaction) until `release()`. */
function holdFirstAuditWrite() {
  let release
  let reached
  const held = new Promise((r) => (release = r))
  const at = new Promise((r) => (reached = r))
  const original = ActivityLog.create.bind(ActivityLog)
  let first = true
  vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
    if (first) {
      first = false
      reached()
      await held
    }
    return original(...args)
  })
  return { at, release }
}

/** Runs `save` held inside its transaction, then `other` against it, then lets `save` finish. Both answers come back. */
async function overlap(save, other) {
  const gate = holdFirstAuditWrite()
  const saving = save().then((r) => r)
  const settledEarly = saving.then(() => 'settled')
  const first = await Promise.race([gate.at.then(() => 'held'), settledEarly])
  if (first !== 'held') throw new Error('the save finished without reaching its audit write')
  const racing = other().then((r) => r)
  await sleep(400)
  gate.release()
  const [a, b] = await Promise.all([saving, racing])
  return { a, b }
}

let ctx
const as = (role = 'owner') => bearer(ctx.tokens[role])
const post = (path, body, role) => request(app).post(`${api}${path}`).set(as(role)).send(body)
const patch = (path, body, role) => request(app).patch(`${api}${path}`).set(as(role)).send(body)
const del = (path, role) => request(app).delete(`${api}${path}`).set(as(role))
const removeMember = (id, role = 'owner') => del(`/org/members/${id}`, role)

beforeEach(async () => {
  ctx = await seedOrg('Overlap')
})

/** A reference that is set must point at a document that exists. */
async function pointsAtNothing(doc, field, Target) {
  const value = doc?.[field]
  const ids = Array.isArray(value) ? value : value ? [value] : []
  for (const id of ids) if (!(await Target.exists({ _id: id }))) return true
  return false
}

describe('a save that points at a record being deleted', () => {
  const company = () => Company.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
  const contact = () => Contact.create({ orgId: ctx.org._id, name: 'Cy', ownerId: ctx.users.owner._id })

  it.each([
    [
      'a lead is created',
      async () => {
        const c = await company()
        return {
          save: () => post('/leads', { name: 'New', companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Lead.findOne({ name: 'New' }).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a lead is moved to the company',
      async () => {
        const c = await company()
        const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
        return {
          save: () => patch(`/leads/${lead._id}`, { companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Lead.findById(lead._id).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a lead is converted',
      async () => {
        const c = await company()
        const lead = await Lead.create({
          orgId: ctx.org._id,
          name: 'Conv',
          ownerId: ctx.users.owner._id,
          companyId: c._id,
        })
        return {
          save: () => post(`/leads/${lead._id}/convert`, {}),
          other: () => del(`/companies/${c._id}`),
          check: async () =>
            pointsAtNothing(await Deal.findOne({ convertedFromLeadId: lead._id }).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a deal is created for a company',
      async () => {
        const c = await company()
        return {
          save: () => post('/deals', { title: 'D', value: 5, companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Deal.findOne({ title: 'D' }).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a deal is created with a contact',
      async () => {
        const k = await contact()
        return {
          save: () => post('/deals', { title: 'D2', value: 5, contactIds: [String(k._id)] }),
          other: () => del(`/contacts/${k._id}`),
          check: async () => pointsAtNothing(await Deal.findOne({ title: 'D2' }).lean(), 'contactIds', Contact),
        }
      },
    ],
    [
      'a deal is given a contact',
      async () => {
        const k = await contact()
        const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
        return {
          save: () => patch(`/deals/${deal._id}`, { contactIds: [String(k._id)] }),
          other: () => del(`/contacts/${k._id}`),
          check: async () => pointsAtNothing(await Deal.findById(deal._id).lean(), 'contactIds', Contact),
        }
      },
    ],
    [
      'a deal is given a company',
      async () => {
        const c = await company()
        const deal = await makeRecord('deals', ctx.org, ctx.users.owner)
        return {
          save: () => patch(`/deals/${deal._id}`, { companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Deal.findById(deal._id).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a contact is created at a company',
      async () => {
        const c = await company()
        return {
          save: () => post('/contacts', { name: 'Cx', companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Contact.findOne({ name: 'Cx' }).lean(), 'companyId', Company),
        }
      },
    ],
    [
      'a contact is moved to a company',
      async () => {
        const c = await company()
        const k = await contact()
        return {
          save: () => patch(`/contacts/${k._id}`, { companyId: String(c._id) }),
          other: () => del(`/companies/${c._id}`),
          check: async () => pointsAtNothing(await Contact.findById(k._id).lean(), 'companyId', Company),
        }
      },
    ],
  ])('%s while the company or contact is deleted: nothing is left pointing at it', async (_name, build) => {
    const { save, other, check } = await build()
    const { a, b } = await overlap(save, other)
    expect([a.status, b.status], JSON.stringify([a.body, b.body])).toEqual(
      expect.arrayContaining([expect.any(Number), 200]),
    )
    expect(b.status, 'the delete').toBe(200)
    expect([200, 201, 400, 404], 'the save').toContain(a.status)
    expect(await check(), 'a reference to a deleted record').toBe(false)
  })
})

describe('a member saves while being removed', () => {
  const body = {
    leads: () => ({ name: 'Mine' }),
    deals: () => ({ title: 'Mine', value: 1 }),
    contacts: () => ({ name: 'Mine' }),
    companies: () => ({ name: 'Mine' }),
    activities: () => ({ type: 'task', title: 'Mine' }),
  }
  const MODELS = { leads: Lead, deals: Deal, contacts: Contact, companies: Company, activities: Activity }
  const FIELD = {
    leads: 'ownerId',
    deals: 'ownerId',
    contacts: 'ownerId',
    companies: 'ownerId',
    activities: 'assigneeId',
  }

  it.each(Object.keys(body))(
    'creates a %s: it is refused, or it moves with the rest; nobody removed owns it',
    async (type) => {
      const memberId = ctx.users.member._id
      const { a, b } = await overlap(
        () => post(`/${type}`, body[type](), 'member'),
        () => removeMember(memberId),
      )
      expect(b.status, 'the removal').toBe(200)
      expect([201, 401, 403]).toContain(a.status)
      expect(await User.exists({ _id: memberId })).toBeNull()
      expect(await MODELS[type].countDocuments({ [FIELD[type]]: memberId }), 'records owned by a removed member').toBe(
        0,
      )
    },
  )

  it('writes a note: the note does not stay under a removed author without a name', async () => {
    const lead = await makeRecord('leads', ctx.org, ctx.users.owner)
    const memberId = ctx.users.member._id
    const { b } = await overlap(
      () => post('/notes', { entityType: 'lead', entityId: String(lead._id), body: 'hello' }, 'member'),
      () => removeMember(memberId),
    )
    expect(b.status).toBe(200)
    for (const n of await Note.find({ authorId: memberId }).lean())
      expect(n.authorName, 'author name kept').toBeTruthy()
  })

  it('converts a lead of their own: the deal is not left owned by the removed member', async () => {
    const lead = await makeRecord('leads', ctx.org, ctx.users.member)
    const memberId = ctx.users.member._id
    const { b } = await overlap(
      () => post(`/leads/${lead._id}/convert`, {}, 'member'),
      () => removeMember(memberId),
    )
    expect(b.status).toBe(200)
    expect(await Deal.countDocuments({ ownerId: memberId })).toBe(0)
  })

  it('an admin is added to a team while removed from the org: the team does not keep them', async () => {
    await Organization.updateOne({ _id: ctx.org._id }, { $push: { teams: { name: 'Sales', memberIds: [] } } })
    const teamId = (await Organization.findById(ctx.org._id).lean()).teams[0]._id
    const memberId = ctx.users.member._id
    const { b } = await overlap(
      () => patch(`/org/teams/${teamId}`, { memberIds: [String(memberId)] }),
      () => removeMember(memberId),
    )
    expect(b.status).toBe(200)
    const team = (await Organization.findById(ctx.org._id).lean()).teams[0]
    expect(team.memberIds.map(String)).not.toContain(String(memberId))
  })
})

describe('an import runs while its user is removed', () => {
  it('stops at the batch that overlaps, and nothing is left owned by the removed member', async () => {
    const rows = ['Name,Email', ...Array.from({ length: 5 }, (_, i) => `Ada ${i},ada${i}@x.test`)].join('\n')
    const up = await request(app)
      .post(`${api}/imports?resource=lead&filename=p.csv`)
      .set(as('member'))
      .set('Content-Type', 'text/csv')
      .send(rows)
    await request(app)
      .post(`${api}/imports/${up.body.data._id}/apply`)
      .set(as('member'))
      .send({ mapping: { name: 'Name', email: 'Email' } })
    const memberId = ctx.users.member._id
    const { b } = await overlap(
      () => drain({ workerId: 'w' }).then((n) => ({ status: 200, body: n })),
      () => removeMember(memberId),
    )
    expect(b.status).toBe(200)
    expect(await Lead.countDocuments({ ownerId: memberId }), 'leads owned by the removed member').toBe(0)
    const job = await ImportJob.findById(up.body.data._id).lean()
    expect(['done', 'failed']).toContain(job.state)
    expect(env).toBeTruthy()
  })
})

describe('the same pairs without a hold, 45 rounds in a random order', () => {
  it('leave no reference to a deleted record and no record owned by a removed member', async () => {
    const seed = Number(process.env.OVERLAP_SEED ?? 20261225)
    let s = seed
    const rand = (n) => {
      s = (s * 1664525 + 1013904223) % 4294967296
      return s % n
    }
    const tally = { saved: 0, refused: 0 }
    for (let round = 0; round < 45; round++) {
      const c = await Company.create({ orgId: ctx.org._id, name: `Co ${round}`, ownerId: ctx.users.owner._id })
      const k = await Contact.create({ orgId: ctx.org._id, name: `K ${round}`, ownerId: ctx.users.owner._id })
      const member = (
        await User.insertMany([
          { orgId: ctx.org._id, name: `M${round}`, email: `m${round}@r.dev`, password: 'x', role: 'member' },
        ])
      )[0]
      const token = (await import('jsonwebtoken')).default.sign(
        { sub: String(member._id), orgId: String(ctx.org._id), role: 'member' },
        process.env.JWT_ACCESS_SECRET,
        { expiresIn: '1h' },
      )
      const mine = { Authorization: `Bearer ${token}` }
      const saves = [
        () => post('/leads', { name: `RL${round}`, companyId: String(c._id) }),
        () => post('/deals', { title: `RD${round}`, value: 1, companyId: String(c._id), contactIds: [String(k._id)] }),
        () => post('/contacts', { name: `RC${round}`, companyId: String(c._id) }),
        () =>
          request(app)
            .post(`${api}/leads`)
            .set(mine)
            .send({ name: `ML${round}` }),
        () =>
          request(app)
            .post(`${api}/companies`)
            .set(mine)
            .send({ name: `MC${round}` }),
        () =>
          request(app)
            .post(`${api}/activities`)
            .set(mine)
            .send({ type: 'task', title: `MA${round}` }),
      ]
      const deletes = [
        () => del(`/companies/${c._id}`),
        () => del(`/contacts/${k._id}`),
        () => removeMember(member._id),
      ]
      const picked = Array.from({ length: 3 }, () => saves[rand(saves.length)]())
      const out = await Promise.all([...picked, ...deletes.map((d) => d())])
      for (const r of out) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500)
      for (const r of out.slice(0, 3)) tally[r.status < 300 ? 'saved' : 'refused'] += 1
      for (const [Model, field, Target] of [
        [Lead, 'companyId', Company],
        [Deal, 'companyId', Company],
        [Deal, 'contactIds', Contact],
        [Contact, 'companyId', Company],
      ]) {
        for (const doc of await Model.find({ orgId: ctx.org._id, [field]: { $exists: true, $ne: null } }).lean()) {
          expect(
            await pointsAtNothing(doc, field, Target),
            `${Model.modelName}.${field} of ${doc._id} (round ${round})`,
          ).toBe(false)
        }
      }
      for (const [Model, field] of [
        [Lead, 'ownerId'],
        [Company, 'ownerId'],
        [Activity, 'assigneeId'],
      ]) {
        expect(
          await Model.countDocuments({ [field]: member._id }),
          `${Model.modelName} owned by a removed member (round ${round})`,
        ).toBe(0)
      }
    }
    console.log(`random overlap: seed ${seed}, ${JSON.stringify(tally)}`)
    expect(mongoose.connection.readyState).toBe(1)
  }, 300_000)
})
