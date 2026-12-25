// CSV import (upload -> mapping -> preview -> dry run -> batched apply by a worker) and streamed export.
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import ImportJob from '../src/models/ImportJob.js'
import { ActivityLog } from '../src/models/Logs.js'
import OutboxEvent from '../src/models/OutboxEvent.js'
import RagIndexJob from '../src/models/RagIndexJob.js'
import { drain, limits, startImportWorker } from '../src/services/importService.js'
import { bearer, seedOrg } from './helpers.js'

let ctx
let other
beforeEach(async () => {
  await ImportJob.deleteMany({})
  ctx = await seedOrg('Csv')
  other = await seedOrg('Csv Other')
})
afterEach(() => vi.restoreAllMocks())

const as = (role = 'owner', c = ctx) => bearer(c.tokens[role])
const upload = (text, { resource = 'lead', role = 'owner', c = ctx, type = 'text/csv' } = {}) =>
  request(app)
    .post(`/api/v1/imports?resource=${resource}&filename=people.csv`)
    .set(as(role, c))
    .set('Content-Type', type)
    .send(text)
const MAP = { name: 'Name', email: 'Email' }
const apply = (id, mapping = MAP, extra = {}, role = 'owner', c = ctx) =>
  request(app)
    .post(`/api/v1/imports/${id}/apply`)
    .set(as(role, c))
    .send({ mapping, ...extra })
const preview = (id, mapping = MAP, role = 'owner') =>
  request(app).post(`/api/v1/imports/${id}/preview`).set(as(role)).send({ mapping })
const csv = (rows, header = 'Name,Email') => [header, ...rows].join('\n')

describe('upload', () => {
  it('reads the header, counts rows, strips a BOM, and suggests a mapping from header names', async () => {
    const res = await upload('﻿Name,E-mail,Phone\nAda,ada@x.test,+4400000000\nBob,bob@x.test,')
    expect(res.status).toBe(201)
    expect(res.body.data).toMatchObject({
      resource: 'lead',
      state: 'uploaded',
      headers: ['Name', 'E-mail', 'Phone'],
      rowCount: 2,
    })
    expect(res.body.data.sample).toEqual([
      ['Ada', 'ada@x.test', '+4400000000'],
      ['Bob', 'bob@x.test', ''],
    ])
    expect(res.body.data.suggestedMapping).toEqual({ name: 'Name', email: 'E-mail', phone: 'Phone' })
  })

  it('refuses text that is not UTF-8, and a declared charset that is not', async () => {
    const bad = await request(app)
      .post('/api/v1/imports?resource=lead')
      .set(as())
      .set('Content-Type', 'text/csv')
      .send(Buffer.from([0x4e, 0x0a, 0xe9, 0xff]))
    expect(bad.status).toBe(400)
    expect(bad.body.error.code).toBe('INVALID_ENCODING')
    const latin = await upload('Name\nA', { type: 'text/csv; charset=iso-8859-1' })
    expect(latin.status).toBe(400)
    expect(latin.body.error.code).toBe('UNSUPPORTED_ENCODING')
  })

  it('enforces the size and row limits, and needs a header and a row', async () => {
    const small = { ...limits }
    limits.importRows = 3
    expect((await upload('Name\n1\n2\n3\n4')).body.error.code).toBe('TOO_MANY_ROWS')
    limits.importRows = small.importRows
    limits.importBytes = 20
    const big = await upload('Name\n' + 'x'.repeat(100))
    expect(big.status).toBe(413)
    limits.importBytes = small.importBytes
    expect((await upload('')).body.error.code).toBe('EMPTY_FILE')
    expect((await upload('Name,Email')).body.error.code).toBe('EMPTY_FILE')
    expect((await upload('Name,Name\nA,B')).body.error.code).toBe('BAD_HEADER')
  })

  it('takes leads, contacts and companies only', async () => {
    expect((await upload('Name\nA', { resource: 'deal' })).status).toBe(400)
    expect((await upload('Name\nA', { resource: 'contact' })).status).toBe(201)
    expect((await upload('Name\nA', { resource: 'company' })).status).toBe(201)
  })

  it('needs a signed-in user', async () => {
    const res = await request(app).post('/api/v1/imports?resource=lead').set('Content-Type', 'text/csv').send('Name\nA')
    expect(res.status).toBe(401)
  })
})

describe('preview and dry run', () => {
  it('shows the first rows with per-row errors, and counts bad rows and duplicates (in the file and in the database)', async () => {
    await Lead.create({ orgId: ctx.org._id, name: 'Existing', email: 'old@x.test', ownerId: ctx.users.owner._id })
    const { body } = await upload(
      csv([
        'Ada,ada@x.test',
        ',nobody@x.test',
        'Bob,not-an-email',
        'Ada Again,ADA@x.test',
        'Old,old@x.test',
        'NoEmail,',
      ]),
    )
    const res = await preview(body.data._id)
    expect(res.status).toBe(200)
    expect(res.body.data.counts).toEqual({ total: 6, valid: 2, invalid: 2, duplicateInFile: 1, duplicateExisting: 1 })
    const rows = res.body.data.rows
    expect(rows.map((r) => [r.line, r.status])).toEqual([
      [2, 'valid'],
      [3, 'invalid'],
      [4, 'invalid'],
      [5, 'duplicate_in_file'],
      [6, 'duplicate_existing'],
      [7, 'valid'],
    ])
    expect(rows[1].errors.join(' ')).toMatch(/name/i)
    expect(rows[2].errors.join(' ')).toMatch(/email/i)
  })

  it('dedupes companies by name, ignoring case', async () => {
    await Company.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
    const { body } = await upload('Name\nACME\nGlobex\nglobex', { resource: 'company' })
    const res = await preview(body.data._id, { name: 'Name' })
    expect(res.body.data.counts).toMatchObject({ valid: 1, duplicateExisting: 1, duplicateInFile: 1 })
  })

  it('a mapping to a header that is not in the file, or none for name, is a 400', async () => {
    const { body } = await upload(csv(['A,a@x.test']))
    expect((await preview(body.data._id, { name: 'Nope' })).status).toBe(400)
    expect((await preview(body.data._id, { email: 'Email' })).status).toBe(400)
    expect((await preview(body.data._id, { name: 'Name', ownerId: 'Email' })).status).toBe(400)
  })

  it('a dry run reports everything and writes nothing', async () => {
    const { body } = await upload(csv(['Ada,ada@x.test', ',x@x.test']))
    const before = await OutboxEvent.countDocuments()
    const res = await apply(body.data._id, MAP, { dryRun: true })
    expect(res.status).toBe(200)
    expect(res.body.data.counts).toMatchObject({ total: 2, valid: 1, invalid: 1 })
    expect(res.body.data.issues).toEqual([expect.objectContaining({ line: 3, status: 'invalid' })])
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(0)
    expect(await OutboxEvent.countDocuments()).toBe(before)
    expect((await ImportJob.findById(body.data._id)).state).toBe('uploaded')
  })
})

describe('apply', () => {
  it('queues a job that a worker runs: records created, logged, announced and indexed', async () => {
    const { body } = await upload(csv(['Ada,ada@x.test', 'Bob,bob@x.test', ',bad@x.test', 'Ada2,ada@x.test']))
    const res = await apply(body.data._id)
    expect(res.status).toBe(202)
    expect(res.body.data).toMatchObject({ state: 'queued' })
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(0) // nothing before a worker runs
    // Index jobs exist only when the AI layer is on; turn it on for this one run.
    env.aiEnabled = true
    try {
      expect(await drain({ workerId: 'w1' })).toBe(1)
    } finally {
      env.aiEnabled = false
    }
    const leads = await Lead.find({ orgId: ctx.org._id }).sort({ name: 1 }).lean()
    expect(leads.map((l) => l.name)).toEqual(['Ada', 'Bob'])
    const job = (await request(app).get(`/api/v1/imports/${body.data._id}`).set(as())).body.data
    expect(job).toMatchObject({
      state: 'done',
      progress: { processed: 4, created: 2, skippedDuplicates: 1, invalid: 1 },
    })
    expect(job.csv).toBeUndefined()
    expect(job.errors).toEqual([{ line: 4, message: expect.stringMatching(/name/i) }])
    expect(await ImportJob.findById(body.data._id).lean()).not.toHaveProperty('csv')
    const events = await OutboxEvent.find({ orgId: ctx.org._id, type: 'lead.created' }).lean()
    expect(events).toHaveLength(2)
    expect(await ActivityLog.countDocuments({ orgId: ctx.org._id, action: 'create', entityType: 'lead' })).toBe(2)
    expect(await RagIndexJob.countDocuments({ orgId: ctx.org._id })).toBeGreaterThanOrEqual(2)
  })

  it('every imported record is owned by the importer: a member, and a manager, cannot assign anyone else', async () => {
    for (const role of ['member', 'manager']) {
      const { body } = await upload(`Name,Email\n${role}-lead,${role}@x.test`, { role })
      await apply(body.data._id, MAP, {}, role)
      await drain({ workerId: 'w' })
      const lead = await Lead.findOne({ orgId: ctx.org._id, email: `${role}@x.test` }).lean()
      expect(String(lead.ownerId)).toBe(String(ctx.users[role]._id))
    }
  })

  it('a file cannot set the owner or the organization: those columns are not mappable', async () => {
    const { body } = await upload('Name,Owner\nA,' + ctx.users.admin._id)
    expect((await apply(body.data._id, { name: 'Name', ownerId: 'Owner' })).status).toBe(400)
    expect((await apply(body.data._id, { name: 'Name', orgId: 'Owner' })).status).toBe(400)
  })

  it('imports contacts and companies the same way', async () => {
    const c = await upload('Name,Email,Title\nCy,cy@x.test,CTO', { resource: 'contact' })
    await apply(c.body.data._id, { name: 'Name', email: 'Email', title: 'Title' })
    await drain({ workerId: 'w' })
    const k = await upload('Name,Domain\nInitech,initech.test', { resource: 'company' })
    await apply(k.body.data._id, { name: 'Name', domain: 'Domain' })
    await drain({ workerId: 'w' })
    expect(await Contact.findOne({ orgId: ctx.org._id, email: 'cy@x.test' })).toMatchObject({ title: 'CTO' })
    expect(await Company.findOne({ orgId: ctx.org._id, name: 'Initech' })).toMatchObject({ domain: 'initech.test' })
  })

  it('runs in batches, each one a transaction: a failure keeps earlier batches, and a rerun finishes the rest', async () => {
    const rows = Array.from({ length: 250 }, (_, i) => `Lead ${i},l${i}@x.test`)
    const { body } = await upload(csv(rows))
    await apply(body.data._id)
    limits.batchSize = 100
    const real = Lead.create.bind(Lead)
    let n = 0
    vi.spyOn(Lead, 'create').mockImplementation((...args) =>
      ++n === 150 ? Promise.reject(new Error('disk on fire')) : real(...args),
    )
    await drain({ workerId: 'w' })
    const failed = await ImportJob.findById(body.data._id).lean()
    expect(failed.state).toBe('failed')
    expect(failed.error.code).toBe('IMPORT_FAILED')
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(100) // batch 1 kept; batch 2 rolled back whole
    expect(failed.progress.created).toBe(100)

    vi.restoreAllMocks()
    const again = await upload(csv(rows))
    await apply(again.body.data._id)
    await drain({ workerId: 'w' })
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(250) // the first 100 were skipped as duplicates
    expect((await ImportJob.findById(again.body.data._id).lean()).progress).toMatchObject({
      created: 150,
      skippedDuplicates: 100,
    })
  })

  it('a worker that dies mid-import is replaced: the next one resumes from the last committed batch', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `R${i},r${i}@x.test`)
    const { body } = await upload(csv(rows))
    await apply(body.data._id)
    limits.batchSize = 10
    await ImportJob.updateOne(
      { _id: body.data._id },
      {
        state: 'running',
        lockedBy: 'dead',
        lockedUntil: new Date(Date.now() - 1000),
        'progress.cursor': 10,
        'progress.processed': 10,
        'progress.created': 10,
      },
    )
    await Lead.insertMany(
      rows.slice(0, 10).map((r) => ({
        orgId: ctx.org._id,
        name: r.split(',')[0],
        email: r.split(',')[1],
        ownerId: ctx.users.owner._id,
      })),
    )
    await drain({ workerId: 'w2' })
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(30)
    expect((await ImportJob.findById(body.data._id).lean()).progress).toMatchObject({ processed: 30, created: 30 })
    limits.batchSize = 100
  })

  it('one import at a time per organization', async () => {
    const a = await upload(csv(['A,a@x.test']))
    const b = await upload(csv(['B,b@x.test']))
    expect((await apply(a.body.data._id)).status).toBe(202)
    const res = await apply(b.body.data._id)
    expect(res.status).toBe(409)
    expect(res.body.error.code).toBe('IMPORT_IN_PROGRESS')
  })

  it('a job is applied once', async () => {
    const a = await upload(csv(['A,a@x.test']))
    await apply(a.body.data._id)
    expect((await apply(a.body.data._id)).status).toBe(409)
  })
})

describe('whose job it is', () => {
  it("another org gets 404 on every route; another user of the same org too (jobs are the uploader's)", async () => {
    const { body } = await upload(csv(['A,a@x.test']))
    const id = body.data._id
    const calls = [
      (c, role) => request(app).get(`/api/v1/imports/${id}`).set(as(role, c)),
      (c, role) => request(app).post(`/api/v1/imports/${id}/preview`).set(as(role, c)).send({ mapping: MAP }),
      (c, role) => request(app).post(`/api/v1/imports/${id}/apply`).set(as(role, c)).send({ mapping: MAP }),
    ]
    for (const call of calls) {
      expect((await call(other, 'owner')).status).toBe(404)
      expect((await call(ctx, 'admin')).status).toBe(404)
    }
    expect((await ImportJob.findById(id)).state).toBe('uploaded')
  })
})

describe('export', () => {
  const get = (path, role = 'owner', c = ctx) =>
    request(app)
      .get(`/api/v1/exports/${path}`)
      .set(as(role, c))
      .buffer(true)
      .parse((res, cb) => {
        let data = ''
        res.setEncoding('utf8')
        res.on('data', (d) => (data += d))
        res.on('end', () => cb(null, data))
      })

  it("streams the org's leads as CSV, only the org's, and logs it", async () => {
    await Lead.create({ orgId: ctx.org._id, name: 'Ada', email: 'ada@x.test', ownerId: ctx.users.owner._id })
    await Lead.create({ orgId: other.org._id, name: 'Foreign', ownerId: other.users.owner._id })
    const res = await get('leads')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toMatch(/text\/csv; charset=utf-8/)
    expect(res.headers['content-disposition']).toMatch(/attachment; filename="leads-\d{4}-\d{2}-\d{2}\.csv"/)
    const text = res.body
    expect(text.startsWith('﻿name,email,phone,source,status,score,ownerId,companyId,createdAt\r\n')).toBe(true)
    expect(text).toContain('Ada,ada@x.test')
    expect(text).not.toContain('Foreign')
    const log = await ActivityLog.findOne({ orgId: ctx.org._id, action: 'export' }).lean()
    expect(log.message).toBe('Exported 1 lead to CSV')
  })

  it('respects the owner filter ("me" or an id)', async () => {
    await Lead.create({ orgId: ctx.org._id, name: 'Mine', ownerId: ctx.users.member._id })
    await Lead.create({ orgId: ctx.org._id, name: 'Theirs', ownerId: ctx.users.owner._id })
    const mine = (await get('leads?ownerId=me', 'member')).body
    expect(mine).toContain('Mine')
    expect(mine).not.toContain('Theirs')
    const byId = (await get(`leads?ownerId=${ctx.users.owner._id}`, 'member')).body
    expect(byId).toContain('Theirs')
    expect(byId).not.toContain('Mine')
    expect((await get('leads?ownerId=nobody')).status).toBe(400)
  })

  it('defuses spreadsheet formulas in every cell', async () => {
    await Lead.create({
      orgId: ctx.org._id,
      name: '=HYPERLINK("http://evil.test","x")',
      email: 'e@x.test',
      source: '@SUM(1)',
      ownerId: ctx.users.owner._id,
    })
    await Company.create({ orgId: ctx.org._id, name: '+1-800', industry: '-2', ownerId: ctx.users.owner._id })
    const leads = (await get('leads')).body
    expect(leads).toContain(`"'=HYPERLINK(""http://evil.test"",""x"")"`)
    expect(leads).toContain("'@SUM(1)")
    expect((await get('companies')).body).toContain("'+1-800,")
  })

  it('exports contacts and companies, refuses anything else, and stops a huge export before it starts', async () => {
    expect((await get('contacts')).status).toBe(200)
    expect((await get('companies')).status).toBe(200)
    expect((await get('deals')).status).toBe(400)
    await Lead.insertMany([1, 2, 3].map((i) => ({ orgId: ctx.org._id, name: `L${i}`, ownerId: ctx.users.owner._id })))
    const was = limits.exportRows
    limits.exportRows = 2
    const res = await request(app).get('/api/v1/exports/leads').set(as())
    limits.exportRows = was
    expect(res.status).toBe(413)
    expect(res.body.error.code).toBe('EXPORT_TOO_LARGE')
  })

  it('a guest is 401', async () => {
    expect((await request(app).get('/api/v1/exports/leads')).status).toBe(401)
  })

  it('what is exported can be imported again', async () => {
    await Lead.create({
      orgId: ctx.org._id,
      name: 'Round Trip',
      email: 'rt@x.test',
      phone: '+4411111111',
      ownerId: ctx.users.owner._id,
    })
    const text = (await get('leads')).body
    const up = await upload(text, { c: other })
    const mapping = up.body.data.suggestedMapping
    expect(mapping).toMatchObject({ name: 'name', email: 'email' })
    await apply(up.body.data._id, mapping, {}, 'owner', other)
    await drain({ workerId: 'w' })
    expect(await Lead.findOne({ orgId: other.org._id, email: 'rt@x.test' })).toMatchObject({ name: 'Round Trip' })
  })
})

describe('gaps found by the coverage run', () => {
  it('a mapping to a field the resource does not have is a 400 BAD_MAPPING', async () => {
    const a = await upload(csv(['A,a@x.test'], 'Name,Email,Site'))
    const res = await preview(a.body.data._id, { name: 'Name', domain: 'Site' })
    expect(res.status).toBe(400)
    expect(res.body.error.code).toBe('BAD_MAPPING')
  })

  it('a storage error while queueing is a 500, not an "import in progress"', async () => {
    const a = await upload(csv(['A,a@x.test']))
    vi.spyOn(ImportJob, 'findOneAndUpdate').mockRejectedValueOnce(new Error('disk full'))
    const res = await apply(a.body.data._id)
    expect(res.status).toBe(500)
    expect(await ImportJob.countDocuments({ state: 'queued' })).toBe(0)
  })

  it('the worker loop runs a queued import, beats, and stops cleanly', async () => {
    const a = await upload(csv(['Loop Lead,loop@x.test']))
    expect((await apply(a.body.data._id)).status).toBe(202)
    const onBeat = vi.fn()
    const worker = startImportWorker({ pollMs: 20, log: { error: vi.fn() }, onBeat })
    for (let i = 0; i < 200 && !(await Lead.exists({ email: 'loop@x.test' })); i++) {
      await new Promise((r) => setTimeout(r, 25))
    }
    await worker.stop()
    expect(await Lead.exists({ email: 'loop@x.test' })).toBeTruthy()
    expect(onBeat).toHaveBeenCalled()
  })

  it('a failing tick is logged and the loop carries on', async () => {
    const error = vi.fn()
    vi.spyOn(ImportJob, 'updateMany').mockRejectedValueOnce(new Error('mongo blip'))
    const worker = startImportWorker({ pollMs: 20, log: { error } })
    for (let i = 0; i < 100 && !error.mock.calls.length; i++) await new Promise((r) => setTimeout(r, 20))
    await worker.stop()
    expect(error).toHaveBeenCalledTimes(1)
  })
})

describe('a job outlives its user', () => {
  it('a user removed or demoted between two batches stops the job at the next batch (audit R3-03)', async () => {
    const User = (await import('../src/models/User.js')).default
    for (const [role, change] of [
      ['manager', (id) => User.deleteOne({ _id: id })],
      ['member', (id) => User.updateOne({ _id: id }, { $set: { role: 'viewer' } }, { strict: false })],
    ]) {
      await ImportJob.deleteMany({ orgId: ctx.org._id })
      await Lead.deleteMany({ orgId: ctx.org._id })
      const { body } = await upload(csv(['A,a@x.test', 'B,b@x.test', 'C,c@x.test', 'D,d@x.test']), { role })
      await apply(body.data._id, MAP, {}, role)
      limits.batchSize = 1
      // Between two batches means after the first batch's transaction has committed: a batch now writes the user's row, so a
      // change made from outside while that transaction is open would wait for it (a removal is a transaction and retries).
      const real = ImportJob.db.transaction.bind(ImportJob.db)
      let batches = 0
      vi.spyOn(ImportJob.db, 'transaction').mockImplementation(async (...args) => {
        const made = await real(...args)
        if (++batches === 1) await change(ctx.users[role]._id)
        return made
      })
      await drain({ workerId: 'w' })
      vi.restoreAllMocks()
      const job = await ImportJob.findById(body.data._id).lean()
      expect(job.state).toBe('failed')
      expect(job.error).toMatchObject({ code: 'IMPORT_USER_GONE' })
      expect(await Lead.countDocuments({ orgId: ctx.org._id }), 'only the batch before the change').toBe(1)
      limits.batchSize = 100
    }
  })

  it('a worker refuses a job whose user was removed or can no longer write, and keeps the rows out', async () => {
    const queue = async (role) => {
      await ImportJob.deleteMany({ orgId: ctx.org._id })
      const { body } = await upload(csv(['Ada,ada@x.test', 'Bob,bob@x.test']), { role })
      await apply(body.data._id, MAP, {}, role)
      return body.data._id
    }
    const failed = async (id) => (await ImportJob.findById(id).lean()).error
    const User = (await import('../src/models/User.js')).default

    let id = await queue('member')
    await User.deleteOne({ _id: ctx.users.member._id })
    await drain({ workerId: 'w' })
    expect(await failed(id)).toMatchObject({ code: 'IMPORT_USER_GONE' })
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(0)

    id = await queue('manager')
    await User.updateOne({ _id: ctx.users.manager._id }, { $set: { role: 'viewer' } }, { strict: false })
    await drain({ workerId: 'w' })
    expect(await failed(id)).toMatchObject({ code: 'IMPORT_USER_GONE' })
    expect(await Lead.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })
})
