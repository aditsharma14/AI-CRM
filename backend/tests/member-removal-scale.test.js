// Removing a member who owns 10,000 records (2,000 of each type) moves them all in the one transaction, well inside MongoDB's
// 60 s limit; the test fails above 10 s, the point at which the design would have to change (ADR 0040).
//   MEMBER_REMOVAL_LOG   a file to append the measured time to (the runner hides console output)
import { appendFileSync } from 'node:fs'

import mongoose from 'mongoose'
import request from 'supertest'
import { expect, it } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { bearer, seedOrg } from './helpers.js'

const N = 2000
it('removes a member who owns 10,000 records in under 10 seconds, all moved', async () => {
  const ctx = await seedOrg('Scale')
  const orgId = ctx.org._id
  const leaver = ctx.users.member._id
  const many = (build) =>
    Array.from({ length: N }, (_, i) => ({ _id: new mongoose.Types.ObjectId(), orgId, ...build(i) }))
  await Lead.collection.insertMany(many((i) => ({ name: `L${i}`, ownerId: leaver, status: 'new' })))
  await Contact.collection.insertMany(many((i) => ({ name: `C${i}`, ownerId: leaver })))
  await Company.collection.insertMany(many((i) => ({ name: `Co${i}`, ownerId: leaver })))
  await Deal.collection.insertMany(
    many((i) => ({
      title: `D${i}`,
      value: 1,
      valueMinor: 100,
      currency: 'USD',
      stageKey: 'new',
      status: 'open',
      ownerId: leaver,
    })),
  )
  await Activity.collection.insertMany(many((i) => ({ type: 'task', title: `T${i}`, assigneeId: leaver })))
  const started = performance.now()
  const res = await request(app).delete(`/api/v1/org/members/${leaver}`).set(bearer(ctx.tokens.owner))
  const ms = Math.round(performance.now() - started)
  if (process.env.MEMBER_REMOVAL_LOG)
    appendFileSync(process.env.MEMBER_REMOVAL_LOG, `removal with ${5 * N} owned records: ${ms} ms\n`)
  expect(res.status).toBe(200)
  expect(ms).toBeLessThan(10_000)
  for (const M of [Lead, Contact, Company, Deal]) expect(await M.countDocuments({ orgId, ownerId: leaver })).toBe(0)
  expect(await Activity.countDocuments({ orgId, assigneeId: leaver })).toBe(0)
  expect(await Lead.countDocuments({ orgId, ownerId: ctx.users.owner._id })).toBe(N)
}, 60_000)
