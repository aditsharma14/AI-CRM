// @ts-check
// Builds one demo organisation's records as plain documents (no database): companies, contacts, leads, deals, activities,
// notes, audit entries and notifications, from a seeded random source. Dates count back from `now` over 12 months.
import mongoose from 'mongoose'

import { companyName, INDUSTRIES, NOTE_BODIES, person, phone, slug, SOURCES, TITLES } from './names.js'
import { allocate, int, pick, rng } from './random.js'

const DAY = 86_400_000
const STAGES = /** @type {const} */ ([
  ['new', 20, 10],
  ['qualified', 20, 30],
  ['proposal', 17, 55],
  ['negotiation', 15, 75],
  ['won', 18, 100],
  ['lost', 10, 0],
])
const LEAD_STATUSES = /** @type {const} */ ([
  ['new', 30],
  ['contacted', 22],
  ['qualified', 20],
  ['unqualified', 13],
  ['converted', 15],
])

/**
 * Splits `total` over the weights so every entry gets at least one (when there is room) and the parts add up to `total`.
 * @template {string} K
 * @param {number} total
 * @param {readonly (readonly [K, number])[]} weights
 * @returns {[K, number][]}
 */
function shares(total, weights) {
  const sum = weights.reduce((s, [, w]) => s + w, 0)
  /** @type {[K, number][]} */
  const out = weights.map(([k, w]) => [k, Math.max(1, Math.floor((total * w) / sum))])
  let diff = total - out.reduce((s, [, n]) => s + n, 0)
  for (let i = 0; diff !== 0; i = (i + 1) % out.length) {
    const entry = /** @type {[K, number]} */ (out[i])
    if (diff > 0) (entry[1]++, diff--)
    else if (entry[1] > 1) (entry[1]--, diff++)
  }
  return out
}

/**
 * @param {object} input
 * @param {import('./orgSpecs.js').DemoOrgSpec} input.spec
 * @param {mongoose.Types.ObjectId} input.orgId
 * @param {{ _id: mongoose.Types.ObjectId, role: string, name: string }[]} input.users
 * @param {Date} input.now
 * @param {{ leads: number, companies: number, contacts: number, deals: number, activities: number, notes: number }} input.counts
 * @returns {Record<'companies' | 'contacts' | 'leads' | 'deals' | 'activities' | 'notes' | 'logs' | 'notifications', Record<string, any>[]>}
 */
export function buildOrgData({ spec, orgId, users, now, counts }) {
  const r = rng(spec.seed)
  const id = () => new mongoose.Types.ObjectId()
  const owner = () => /** @type {{ _id: mongoose.Types.ObjectId, name: string }} */ (pick(r, users))
  /**
   * A moment `maxDays` back from now, more of them recent.
   * @param {number} maxDays
   * @returns {Date}
   */
  const past = (maxDays) => new Date(now.getTime() - Math.floor(maxDays * DAY * r() ** 1.35))
  /**
   * @param {Date} from
   * @param {number} minDays
   * @param {number} maxDays
   * @returns {Date}
   */
  const after = (from, minDays, maxDays) =>
    new Date(Math.min(now.getTime(), from.getTime() + int(r, minDays, maxDays) * DAY + int(r, 0, DAY - 1)))
  const money = () => (spec.currency === 'INR' ? int(r, 40, 2400) * 1000 : int(r, 2, 150) * 1000)
  const taken = new Set()

  const companies = Array.from({ length: counts.companies }, () => {
    const name = companyName(r, taken)
    const at = past(360)
    return {
      _id: id(),
      orgId,
      name,
      domain: `${slug(name)}.example.com`,
      industry: pick(r, INDUSTRIES),
      size: pick(r, /** @type {const} */ (['1-10', '11-50', '51-200', '201-1000', '1000+'])),
      ownerId: owner()._id,
      createdAt: at,
      updatedAt: at,
    }
  })

  let n = 0
  const contacts = Array.from({ length: counts.contacts }, () => {
    const { first, last } = person(r)
    const company = r() < 0.85 ? pick(r, companies) : null
    const at = company ? after(company.createdAt, 0, 90) : past(350)
    return {
      _id: id(),
      orgId,
      name: `${first} ${last}`,
      email: `${first}.${last}.${++n}@${company ? company.domain : 'example.com'}`.toLowerCase(),
      phone: phone(r, spec.currency),
      title: pick(r, TITLES),
      companyId: company?._id,
      ownerId: owner()._id,
      tags: r() < 0.3 ? [pick(r, ['vip', 'partner', 'renewal'])] : [],
      createdAt: at,
      updatedAt: at,
    }
  })

  const statuses = allocate(r, shares(counts.leads, LEAD_STATUSES))
  const leads = statuses.map((status, i) => {
    const { first, last } = person(r)
    const at = i === 0 ? new Date(now.getTime() - 361 * DAY) : past(360)
    const company = r() < 0.7 ? pick(r, companies) : null
    return {
      _id: id(),
      orgId,
      name: `${first} ${last}`,
      email: `${first}.${last}.l${i + 1}@example.com`.toLowerCase(),
      phone: phone(r, spec.currency),
      source: pick(r, SOURCES),
      status,
      score: 0,
      companyId: company?._id,
      ownerId: owner()._id,
      createdAt: at,
      updatedAt: after(at, 0, 30),
    }
  })

  const stageOf = allocate(
    r,
    shares(
      counts.deals,
      STAGES.map(([k, w]) => /** @type {const} */ ([k, w])),
    ),
  )
  const converted = leads.filter((l) => l.status === 'converted')
  const deals = stageOf.map((stageKey, i) => {
    const probability = /** @type {number} */ (STAGES.find(([k]) => k === stageKey)?.[2])
    const lead = converted[i] // the first deals are the ones leads converted into
    const at = lead ? after(lead.createdAt, 1, 20) : past(340)
    const closed = stageKey === 'won' || stageKey === 'lost'
    const company = pick(r, companies)
    const closedAt = closed ? after(at, 5, 60) : undefined
    return {
      _id: id(),
      orgId,
      title: `${company.name}: ${pick(r, ['annual plan', 'pilot', 'expansion', 'renewal', 'onboarding package'])}`,
      value: money(),
      currency: spec.currency,
      stageKey,
      probability,
      companyId: company._id,
      contactIds: contacts
        .filter((c) => String(c.companyId) === String(company._id))
        .slice(0, 2)
        .map((c) => c._id),
      ownerId: owner()._id,
      ...(lead ? { convertedFromLeadId: lead._id } : {}),
      status: stageKey === 'won' ? 'won' : stageKey === 'lost' ? 'lost' : 'open',
      ...(stageKey === 'lost' ? { wonLostReason: pick(r, ['Price', 'Went with a competitor', 'No budget']) } : {}),
      ...(stageKey === 'won' ? { wonLostReason: pick(r, ['Fast onboarding', 'Best price', 'Referral']) } : {}),
      ...(closedAt ? { closedAt } : {}),
      createdAt: at,
      updatedAt: closedAt ?? after(at, 0, 20),
    }
  })
  converted.forEach((lead, i) => {
    const deal = deals[i]
    if (!deal) return
    Object.assign(lead, { convertedToDealId: deal._id, convertedAt: deal.createdAt })
  })

  /** @type {{ type: 'lead' | 'contact' | 'company' | 'deal', doc: { _id: mongoose.Types.ObjectId, createdAt: Date } }[]} */
  const targets = [
    ...leads.map((doc) => /** @type {const} */ ({ type: 'lead', doc })),
    ...contacts.map((doc) => /** @type {const} */ ({ type: 'contact', doc })),
    ...companies.map((doc) => /** @type {const} */ ({ type: 'company', doc })),
    ...deals.map((doc) => /** @type {const} */ ({ type: 'deal', doc })),
  ]

  const activities = Array.from({ length: counts.activities }, () => {
    const type = pick(r, /** @type {const} */ (['task', 'task', 'call', 'meeting', 'event']))
    const target = pick(r, targets)
    const created = after(target.doc.createdAt, 0, 30)
    const due = new Date(created.getTime() + int(r, -5, 25) * DAY)
    const isTask = type === 'task'
    return {
      _id: id(),
      orgId,
      type,
      title: `${{ task: 'Follow up', call: 'Call', meeting: 'Meeting', event: 'Event' }[type]}: ${pick(r, ['pricing', 'contract', 'demo', 'onboarding', 'renewal', 'intro'])}`,
      assigneeId: owner()._id,
      linkedTo: { entityType: target.type, entityId: target.doc._id },
      ...(isTask
        ? { dueDate: due, priority: pick(r, /** @type {const} */ (['low', 'medium', 'high'])) }
        : { startAt: due, endAt: new Date(due.getTime() + 3_600_000) }),
      status: due.getTime() < now.getTime() && r() < 0.8 ? 'done' : 'open',
      createdAt: created,
      updatedAt: created,
    }
  })

  const notes = Array.from({ length: counts.notes }, () => {
    const target = pick(r, targets)
    const at = after(target.doc.createdAt, 0, 60)
    return {
      _id: id(),
      orgId,
      entityType: target.type,
      entityId: target.doc._id,
      body: pick(r, NOTE_BODIES),
      authorId: owner()._id,
      createdAt: at,
      updatedAt: at,
    }
  })

  const label = { lead: 'lead', contact: 'contact', company: 'company', deal: 'deal' }
  const logs = targets
    .filter(() => r() < 0.35)
    .map((t) => {
      const who = owner()
      const doc = /** @type {{ name?: string, title?: string, createdAt: Date, _id: mongoose.Types.ObjectId }} */ (
        t.doc
      )
      return {
        orgId,
        userId: who._id,
        action: 'create',
        entityType: t.type,
        entityId: doc._id,
        message: `${who.name} created ${label[t.type]} "${doc.name ?? doc.title}"`,
        createdAt: doc.createdAt,
        updatedAt: doc.createdAt,
      }
    })

  const notifications = users.flatMap((u) =>
    Array.from({ length: 6 }, () => {
      const t = pick(r, targets)
      const doc = /** @type {{ name?: string, title?: string }} */ (t.doc)
      // Notifications expire after 90 days (Logs.js), so these stay well inside that.
      const at = new Date(now.getTime() - int(r, 0, 40) * DAY - int(r, 0, DAY - 1))
      return {
        orgId,
        userId: u._id,
        entityType: t.type,
        entityId: t.doc._id,
        message: `${pick(r, ['New activity on', 'Stage changed for', 'A note was added to'])} ${label[t.type]} "${doc.name ?? doc.title}"`,
        read: r() < 0.5,
        createdAt: at,
        updatedAt: at,
      }
    }),
  )

  return { companies, contacts, leads, deals, activities, notes, logs, notifications }
}
