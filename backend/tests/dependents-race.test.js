// A note or activity created while its parent is being deleted must not outlive it, and a convert that loses to a delete is a
// 404, not ALREADY_CONVERTED (audit R3-02, N4-04). Each case runs 50 times: the race is a matter of timing.
import request from 'supertest'
import { beforeAll, describe, expect, it } from 'vitest'

import { backfillOrphanDependents } from '../scripts/backfill-orphan-dependents.js'
import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import Note from '../src/models/Note.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const RUNS = 50
let ctx
const as = () => bearer(ctx.tokens.owner)

beforeAll(async () => {
  ctx = await seedOrg('Dependents race')
})

const note = (entityType, entityId) =>
  request(app)
    .post(`${api}/notes`)
    .set(as())
    .send({ entityType, entityId: String(entityId), body: 'racing note' })
const activity = (entityType, entityId) =>
  request(app)
    .post(`${api}/activities`)
    .set(as())
    .send({ type: 'task', title: 'racing task', linkedTo: { entityType, entityId: String(entityId) } })

describe('create against a parent that is being deleted', () => {
  for (const [label, Model, path, type] of [
    ['lead', Lead, 'leads', 'lead'],
    ['contact', Contact, 'contacts', 'contact'],
    ['company', Company, 'companies', 'company'],
  ]) {
    it(`${RUNS} runs: a note and an activity racing a ${label} delete leave no orphan`, async () => {
      const outcomes = { deleted: 0, noteMade: 0, activityMade: 0 }
      for (let i = 0; i < RUNS; i++) {
        const parent = await Model.create({
          orgId: ctx.org._id,
          name: `Race ${label} ${i}`,
          ownerId: ctx.users.owner._id,
        })
        const [del, n, a] = await Promise.all([
          request(app).delete(`${api}/${path}/${parent._id}`).set(as()),
          note(type, parent._id),
          activity(type, parent._id),
        ])
        expect(del.status, 'the delete').toBe(200)
        // A create that lost is refused like any create against a missing parent; one that won was taken by the delete.
        expect([201, 400], `note ${n.status} ${JSON.stringify(n.body.error)}`).toContain(n.status)
        expect([201, 400], `activity ${a.status} ${JSON.stringify(a.body.error)}`).toContain(a.status)
        outcomes.deleted += 1
        outcomes.noteMade += n.status === 201 ? 1 : 0
        outcomes.activityMade += a.status === 201 ? 1 : 0
        expect(await Note.countDocuments({ entityType: type, entityId: parent._id }), 'orphan notes').toBe(0)
        expect(
          await Activity.countDocuments({ 'linkedTo.entityType': type, 'linkedTo.entityId': parent._id }),
          'orphan activities',
        ).toBe(0)
      }
      console.log(`${label}: ${JSON.stringify(outcomes)} of ${RUNS}`)
    }, 120_000)
  }

  it('the orphan backfill, run as a dry run afterwards, finds nothing', async () => {
    expect(await backfillOrphanDependents({ apply: false })).toMatchObject({ notes: 0, activities: 0 })
  })
})

describe('convert against a lead that is being deleted', () => {
  it(`${RUNS} runs: two converts and a delete never answer ALREADY_CONVERTED for a lead nobody converted`, async () => {
    let lostToDelete = 0
    for (let i = 0; i < RUNS; i++) {
      const lead = await Lead.create({ orgId: ctx.org._id, name: `Convert race ${i}`, ownerId: ctx.users.owner._id })
      const convert = () => request(app).post(`${api}/leads/${lead._id}/convert`).set(as()).send({})
      const [a, b, del] = await Promise.all([
        convert(),
        convert(),
        request(app).delete(`${api}/leads/${lead._id}`).set(as()),
      ])
      expect(del.status).toBe(200)
      const deals = await Deal.countDocuments({ convertedFromLeadId: lead._id })
      expect(deals, 'at most one deal').toBeLessThanOrEqual(1)
      if (deals === 0) {
        lostToDelete += 1
        for (const res of [a, b]) {
          expect(res.status, JSON.stringify(res.body.error)).toBe(404)
        }
      }
    }
    console.log(`converts that lost to the delete: ${lostToDelete} of ${RUNS}`)
  }, 120_000)
})
