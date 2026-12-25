// Deleting a record leaves no reference that blocks a later action (plan 80 D7, D8, ADR 0040): a company's leads, contacts and
// deals lose their `companyId`; a contact leaves its deals' `contactIds`; a deleted deal or lead is forgotten by the one
// converted from or to it. All in the delete's own transaction, scoped by org.
import mongoose from 'mongoose'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { auditReferences } from '../scripts/audit-references.js'
import app from '../src/app.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { bearer, seedOrg } from './helpers.js'

const api = '/api/v1'
const del = (ctx, path) => request(app).delete(`${api}${path}`).set(bearer(ctx.tokens.owner))
const dangling = async (...pairs) => {
  const report = await auditReferences(mongoose.connection.db)
  return report.filter((r) => pairs.some(([from, field]) => r.from === from && r.field === field) && r.dangling > 0)
}

async function orgWithCompany() {
  const ctx = await seedOrg('Links')
  const { org, users } = ctx
  const ownerId = users.owner._id
  const company = await Company.create({ orgId: org._id, name: 'Acme', ownerId })
  const lead = await Lead.create({ orgId: org._id, name: 'L', ownerId, companyId: company._id })
  const contact = await Contact.create({ orgId: org._id, name: 'C', ownerId, companyId: company._id })
  const deal = await Deal.create({
    orgId: org._id,
    title: 'D',
    value: 5,
    currency: 'USD',
    stageKey: 'new',
    ownerId,
    companyId: company._id,
    contactIds: [contact._id],
  })
  return { ...ctx, company, lead, contact, deal }
}

describe('deleting a company', () => {
  it('unlinks its leads, contacts and deals, and the lead then converts', async () => {
    const ctx = await orgWithCompany()
    expect((await del(ctx, `/companies/${ctx.company._id}`)).status).toBe(200)
    for (const [model, id] of [
      [Lead, ctx.lead._id],
      [Contact, ctx.contact._id],
      [Deal, ctx.deal._id],
    ])
      expect((await model.findById(id).lean()).companyId, model.modelName).toBeUndefined()
    const convert = await request(app)
      .post(`${api}/leads/${ctx.lead._id}/convert`)
      .set(bearer(ctx.tokens.owner))
      .send({})
    expect(convert.status).toBe(201)
    expect(await dangling(['leads', 'companyId'], ['contacts', 'companyId'], ['deals', 'companyId'])).toEqual([])
  })

  it('touches only its own org', async () => {
    const ctx = await orgWithCompany()
    const other = await orgWithCompany()
    await del(ctx, `/companies/${ctx.company._id}`)
    expect(String((await Lead.findById(other.lead._id).lean()).companyId)).toBe(String(other.company._id))
  })

  it('says how many records it will unlink: GET /companies/:id/links', async () => {
    const ctx = await orgWithCompany()
    const res = await request(app).get(`${api}/companies/${ctx.company._id}/links`).set(bearer(ctx.tokens.owner))
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ leads: 1, contacts: 1, deals: 1 })
  })

  it('is all or nothing: a failure while unlinking keeps the company and every link', async () => {
    const ctx = await orgWithCompany()
    const spy = vi.spyOn(Deal, 'updateMany').mockRejectedValueOnce(new Error('disk full'))
    const res = await del(ctx, `/companies/${ctx.company._id}`)
    spy.mockRestore()
    expect(res.status).toBe(500)
    expect(await Company.exists({ _id: ctx.company._id })).toBeTruthy()
    expect(String((await Lead.findById(ctx.lead._id).lean()).companyId)).toBe(String(ctx.company._id))
  })
})

describe('deleting a contact', () => {
  it('takes it out of its deals', async () => {
    const ctx = await orgWithCompany()
    expect((await del(ctx, `/contacts/${ctx.contact._id}`)).status).toBe(200)
    expect((await Deal.findById(ctx.deal._id).lean()).contactIds).toEqual([])
    expect(await dangling(['deals', 'contactIds'])).toEqual([])
  })
  it('says how many deals it will leave: GET /contacts/:id/links', async () => {
    const ctx = await orgWithCompany()
    const res = await request(app).get(`${api}/contacts/${ctx.contact._id}/links`).set(bearer(ctx.tokens.owner))
    expect(res.body.data).toEqual({ deals: 1 })
  })
})

describe('deleting what a conversion points at', () => {
  it('a deal: the lead it was converted from forgets it', async () => {
    const ctx = await orgWithCompany()
    const converted = await request(app)
      .post(`${api}/leads/${ctx.lead._id}/convert`)
      .set(bearer(ctx.tokens.owner))
      .send({})
    const dealId = converted.body.data._id
    expect(String((await Lead.findById(ctx.lead._id).lean()).convertedToDealId)).toBe(dealId)
    expect((await del(ctx, `/deals/${dealId}`)).status).toBe(200)
    expect((await Lead.findById(ctx.lead._id).lean()).convertedToDealId).toBeUndefined()
    expect(await dangling(['leads', 'convertedToDealId'])).toEqual([])
  })
  it('a lead: the deal made from it forgets it', async () => {
    const ctx = await orgWithCompany()
    const converted = await request(app)
      .post(`${api}/leads/${ctx.lead._id}/convert`)
      .set(bearer(ctx.tokens.owner))
      .send({})
    expect((await del(ctx, `/leads/${ctx.lead._id}`)).status).toBe(200)
    expect((await Deal.findById(converted.body.data._id).lean()).convertedFromLeadId).toBeUndefined()
    expect(await dangling(['deals', 'convertedFromLeadId'])).toEqual([])
  })
})
