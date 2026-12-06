// Every CRM write commits together with its audit entry (and its notification, where there is one): when the log
// write fails, the write rolls back; when nothing fails, exactly one entry is written. CLAUDE.md §7 rule 6.
import request from 'supertest'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import app from '../src/app.js'
import Activity from '../src/models/Activity.js'
import { Company, Contact, Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import { ActivityLog, Notification } from '../src/models/Logs.js'
import Note from '../src/models/Note.js'
import * as logService from '../src/services/activityLogService.js'
import { bearer, makeRecord, seedOrg } from './helpers.js'

const api = '/api/v1'
let ctx

beforeAll(async () => {
  ctx = await seedOrg('Audit atomic')
})
afterEach(() => vi.restoreAllMocks())

const as = (role = 'owner') => bearer(ctx.tokens[role])
const send = (method, path, body) => request(app)[method](`${api}${path}`).set(as()).send(body)
const entries = (entityId) => ActivityLog.find({ entityId }).sort({ _id: 1 })
const owner = () => ctx.users.owner

/** Every audit write (or only those of one action) fails, as a database error would. */
function failLogging(action) {
  const real = logService.logActivity
  vi.spyOn(logService, 'logActivity').mockImplementation((entry, options) => {
    if (action && entry.action !== action) return real(entry, options)
    throw new Error('audit log is down')
  })
}

/**
 * One row per write: how to make a record to act on, the request, what the write changes, the audit entry it leaves.
 * `exists`/`value` read the record back, so a rollback is proved on the document, not on the response.
 */
const CASES = [
  {
    name: 'lead create',
    run: () => send('post', '/leads', { name: 'Atomic lead' }),
    find: () => Lead.findOne({ name: 'Atomic lead' }),
    action: 'create',
    message: 'Created lead "Atomic lead"',
  },
  {
    name: 'lead update',
    make: () => makeRecord('leads', ctx.org, owner()),
    run: (doc) => send('patch', `/leads/${doc._id}`, { name: 'Atomic renamed' }),
    unchanged: async (doc) => (await Lead.findById(doc._id)).name === 'Lead',
    action: 'update',
    message: 'Updated lead "Atomic renamed"',
  },
  {
    name: 'lead delete',
    make: () => makeRecord('leads', ctx.org, owner()),
    run: (doc) => send('delete', `/leads/${doc._id}`),
    unchanged: async (doc) => Boolean(await Lead.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted lead "Lead"',
  },
  {
    name: 'contact create',
    run: () => send('post', '/contacts', { name: 'Atomic contact' }),
    find: () => Contact.findOne({ name: 'Atomic contact' }),
    action: 'create',
    message: 'Created contact "Atomic contact"',
  },
  {
    name: 'contact update',
    make: () => makeRecord('contacts', ctx.org, owner()),
    run: (doc) => send('patch', `/contacts/${doc._id}`, { name: 'Atomic renamed' }),
    unchanged: async (doc) => (await Contact.findById(doc._id)).name === 'Contact',
    action: 'update',
    message: 'Updated contact "Atomic renamed"',
  },
  {
    name: 'contact delete',
    make: () => makeRecord('contacts', ctx.org, owner()),
    run: (doc) => send('delete', `/contacts/${doc._id}`),
    unchanged: async (doc) => Boolean(await Contact.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted contact "Contact"',
  },
  {
    name: 'company create',
    run: () => send('post', '/companies', { name: 'Atomic company' }),
    find: () => Company.findOne({ name: 'Atomic company' }),
    action: 'create',
    message: 'Created company "Atomic company"',
  },
  {
    name: 'company update',
    make: () => makeRecord('companies', ctx.org, owner()),
    run: (doc) => send('patch', `/companies/${doc._id}`, { name: 'Atomic renamed' }),
    unchanged: async (doc) => (await Company.findById(doc._id)).name === 'Company',
    action: 'update',
    message: 'Updated company "Atomic renamed"',
  },
  {
    name: 'company delete',
    make: () => makeRecord('companies', ctx.org, owner()),
    run: (doc) => send('delete', `/companies/${doc._id}`),
    unchanged: async (doc) => Boolean(await Company.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted company "Company"',
  },
  {
    name: 'deal create',
    run: () => send('post', '/deals', { title: 'Atomic deal', value: 5, stageKey: 'qualified' }),
    find: () => Deal.findOne({ title: 'Atomic deal' }),
    action: 'create',
    message: 'Created deal "Atomic deal"',
  },
  {
    name: 'deal update',
    make: () => makeRecord('deals', ctx.org, owner()),
    run: (doc) => send('patch', `/deals/${doc._id}`, { title: 'Atomic renamed' }),
    unchanged: async (doc) => (await Deal.findById(doc._id)).title === 'Deal',
    action: 'update',
    message: 'Updated deal "Atomic renamed"',
  },
  {
    name: 'deal delete',
    make: () => makeRecord('deals', ctx.org, owner()),
    run: (doc) => send('delete', `/deals/${doc._id}`),
    unchanged: async (doc) => Boolean(await Deal.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted deal "Deal"',
  },
  {
    name: 'activity create',
    run: () => send('post', '/activities', { type: 'task', title: 'Atomic task' }),
    find: () => Activity.findOne({ title: 'Atomic task' }),
    action: 'create',
    message: 'Created task "Atomic task"',
  },
  {
    name: 'activity update',
    make: () => makeRecord('activities', ctx.org, owner()),
    run: (doc) => send('patch', `/activities/${doc._id}`, { title: 'Atomic renamed' }),
    unchanged: async (doc) => (await Activity.findById(doc._id)).title === 'Task',
    action: 'update',
    message: 'Updated task "Atomic renamed"',
  },
  {
    name: 'activity delete',
    make: () => makeRecord('activities', ctx.org, owner()),
    run: (doc) => send('delete', `/activities/${doc._id}`),
    unchanged: async (doc) => Boolean(await Activity.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted task "Task"',
  },
  {
    name: 'activity toggle',
    make: () => makeRecord('activities', ctx.org, owner()),
    run: (doc) => send('patch', `/activities/${doc._id}/toggle-status`),
    unchanged: async (doc) => (await Activity.findById(doc._id)).status === 'open',
    action: 'toggle',
    message: 'Marked task "Task" as done',
  },
  {
    name: 'note create',
    make: () => makeRecord('leads', ctx.org, owner()),
    run: (lead) => send('post', '/notes', { entityType: 'lead', entityId: String(lead._id), body: 'Atomic note' }),
    find: () => Note.findOne({ body: 'Atomic note' }),
    action: 'create',
    message: 'Created note "Atomic note" on a lead',
  },
  {
    name: 'note update',
    make: () => makeRecord('notes', ctx.org, owner()),
    run: (doc) => send('patch', `/notes/${doc._id}`, { body: 'Atomic edited' }),
    unchanged: async (doc) => (await Note.findById(doc._id)).body === 'Note',
    action: 'update',
    message: 'Updated note "Atomic edited" on a lead',
  },
  {
    name: 'note delete',
    make: () => makeRecord('notes', ctx.org, owner()),
    run: (doc) => send('delete', `/notes/${doc._id}`),
    unchanged: async (doc) => Boolean(await Note.exists({ _id: doc._id })),
    action: 'delete',
    message: 'Deleted note "Note" on a lead',
  },
]

describe.each(CASES)('$name', ({ make, run, find, unchanged, action, message }) => {
  it('when the audit write fails, the write rolls back', async () => {
    const doc = make ? await make() : undefined
    failLogging()
    const res = await run(doc)

    expect(res.status).toBe(500)
    if (find) expect(await find()).toBeNull()
    if (unchanged) expect(await unchanged(doc)).toBe(true)
    if (doc) expect(await entries(doc._id)).toHaveLength(0)
  })

  it('otherwise it leaves exactly one audit entry, with a clear message', async () => {
    const doc = make ? await make() : undefined
    const res = await run(doc)

    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300)
    const id = find ? (await find())._id : doc._id
    const written = await entries(id)
    expect(written.map((e) => [e.action, e.message])).toEqual([[action, message]])
  })
})

describe('a toggle back', () => {
  it('is logged as a reopen', async () => {
    const doc = await makeRecord('activities', ctx.org, owner())
    await send('patch', `/activities/${doc._id}/toggle-status`)
    await send('patch', `/activities/${doc._id}/toggle-status`)
    expect((await entries(doc._id)).map((e) => e.message)).toEqual([
      'Marked task "Task" as done',
      'Reopened task "Task"',
    ])
  })
})

describe('a deal created in a closing stage', () => {
  it('rolls back when its close entry fails', async () => {
    failLogging('close')
    const res = await send('post', '/deals', { title: 'Closed at birth', value: 5, stageKey: 'won' })
    expect(res.status).toBe(500)
    expect(await Deal.findOne({ title: 'Closed at birth' })).toBeNull()
  })

  it('rolls back when its notification fails, taking the audit entries with it', async () => {
    vi.spyOn(logService, 'notify').mockImplementation(() => {
      throw new Error('notifications are down')
    })
    const res = await send('post', '/deals', { title: 'Closed at birth 2', value: 5, stageKey: 'won' })
    expect(res.status).toBe(500)
    expect(await Deal.findOne({ title: 'Closed at birth 2' })).toBeNull()
    expect(await ActivityLog.countDocuments({ message: /Closed at birth 2/ })).toBe(0)
  })

  it('writes the deal, its two entries and one notification when nothing fails', async () => {
    const res = await send('post', '/deals', { title: 'Closed at birth 3', value: 5, stageKey: 'won' })
    expect(res.status).toBe(201)
    const id = res.body.data._id
    expect((await entries(id)).map((e) => e.action)).toEqual(['create', 'close'])
    expect(await Notification.countDocuments({ entityId: id })).toBe(1)
  })
})

describe('writes that already ran in a transaction stay atomic', () => {
  it('lead convert rolls back when the notification fails', async () => {
    const lead = await makeRecord('leads', ctx.org, owner())
    vi.spyOn(logService, 'notify').mockImplementation(() => {
      throw new Error('notifications are down')
    })
    const res = await send('post', `/leads/${lead._id}/convert`, { stageKey: 'won' })
    expect(res.status).toBe(500)
    expect((await Lead.findById(lead._id)).status).not.toBe('converted')
  })
})
