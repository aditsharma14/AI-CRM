// The demo's starting data: a fictional Pune office-supplies distributor, its sales manager and one rep, INR deals in
// every stage, and 60 days of tasks, meetings, notes and history. Dates are relative to `now`, so it never goes stale.

import { demoPrediction } from './score.js'
import {
  ACTIVITIES,
  COMPANIES,
  CONTACTS,
  DEALS,
  DEMO_ACCOUNTS,
  KIND,
  LEADS,
  MANAGER_ID,
  MEMBER_ID,
  NOTES,
  oid,
  ORG_ID,
  STAGES,
  TEMPLATES,
} from './seedData.js'

// Importers take these from here.
export { DEMO_ACCOUNTS, KIND, MANAGER_ID, MEMBER_ID, oid } from './seedData.js'

const DAY = 24 * 60 * 60 * 1000

/**
 * A fresh copy of the demo's data, dated relative to `now`.
 * @param {Date} [now]
 */
export function createSeed(now = new Date()) {
  const at = (daysAgo, hour = 10) => {
    const d = new Date(now.getTime() - daysAgo * DAY)
    d.setUTCHours(hour - 5, 30, 0, 0) // :30 past the hour in IST
    return d.toISOString()
  }
  const stamps = (daysAgo, hour) => ({ createdAt: at(daysAgo, hour), updatedAt: at(daysAgo, hour) })

  const USERS = [
    {
      _id: MANAGER_ID,
      name: 'Priya Nair',
      email: DEMO_ACCOUNTS.manager.email,
      role: 'manager',
      isEmailVerified: true,
      createdAt: at(60),
    },
    {
      _id: MEMBER_ID,
      name: 'Arjun Mehta',
      email: DEMO_ACCOUNTS.member.email,
      role: 'member',
      isEmailVerified: true,
      createdAt: at(60),
    },
  ]

  const org = {
    _id: ORG_ID,
    name: 'Kaveri Office Solutions',
    plan: 'trial',
    currency: 'INR',
    ownerId: MANAGER_ID,
    teams: [{ name: 'Pune West', memberIds: [MANAGER_ID, MEMBER_ID], _id: oid(KIND.team, 1), ...stamps(60) }],
    pipelineStages: STAGES,
    emailTemplates: [],
    ...stamps(60),
    __v: 0,
  }
  const emailTemplates = TEMPLATES.map(([tName, subject, body], i) => ({
    name: tName,
    subject,
    body,
    _id: oid(KIND.template, i + 1),
    ...stamps(59 - i),
  }))

  const companies = COMPANIES.map(([cName, domain, industry, size, ownerId, days], i) => ({
    _id: oid(KIND.company, i + 1),
    orgId: ORG_ID,
    name: cName,
    domain,
    industry,
    size,
    ownerId,
    ...stamps(days),
    __v: 0,
  }))
  const companyId = (n) => (n ? oid(KIND.company, n) : undefined)

  const contacts = CONTACTS.map(([cName, email, phone, title, company, ownerId, days, tags], i) => ({
    _id: oid(KIND.contact, i + 1),
    orgId: ORG_ID,
    name: cName,
    email,
    phone,
    title,
    companyId: companyId(company),
    ownerId,
    tags,
    ...stamps(days),
    __v: 0,
  }))

  const deals = DEALS.map(
    (
      [title, value, stageKey, probability, company, contactNos, ownerId, days, closed, reason, fromLead, currency],
      i,
    ) => {
      const deal = {
        _id: oid(KIND.deal, i + 1),
        orgId: ORG_ID,
        title,
        value,
        currency: currency ?? org.currency,
        stageKey,
        probability,
        companyId: companyId(company),
        contactIds: contactNos.map((n) => oid(KIND.contact, n)),
        ownerId,
        status: stageKey === 'won' || stageKey === 'lost' ? stageKey : 'open',
        ...stamps(days),
        __v: 0,
      }
      if (closed != null) Object.assign(deal, { closedAt: at(closed, 15), updatedAt: at(closed, 15) })
      if (reason) deal.wonLostReason = reason
      if (fromLead) deal.convertedFromLeadId = oid(KIND.lead, fromLead)
      return deal
    },
  )
  const dealFromLead = new Map(deals.filter((d) => d.convertedFromLeadId).map((d) => [d.convertedFromLeadId, d]))

  const leads = LEADS.map(([lName, email, phone, source, status, company, ownerId, days], i) => {
    const lead = {
      _id: oid(KIND.lead, i + 1),
      orgId: ORG_ID,
      name: lName,
      email: email ?? undefined,
      phone: phone ?? undefined,
      source,
      status,
      score: 0,
      companyId: companyId(company),
      ownerId,
      ...stamps(days),
      __v: 0,
    }
    const deal = dealFromLead.get(lead._id)
    if (deal)
      Object.assign(lead, { convertedToDealId: deal._id, convertedAt: deal.createdAt, updatedAt: deal.createdAt })
    // Open leads carry a score, as the real worker would have stored one (a converted or unqualified lead has none).
    if (['new', 'contacted', 'qualified'].includes(status)) lead.prediction = demoPrediction(lead, now)
    return lead
  })

  const entityId = ([kind, n]) => oid(KIND[kind], n)
  const activities = ACTIVITIES.map(
    ([type, title, description, priority, assigneeId, [inDays, hour], status, link], i) => {
      const when = at(-inDays, hour)
      const activity = {
        _id: oid(KIND.activity, i + 1),
        orgId: ORG_ID,
        type,
        title,
        assigneeId,
        allDay: false,
        status,
        createdAt: at(Math.max(-inDays, 0) + 3, 9),
        updatedAt: at(Math.max(-inDays, 0), 9),
        __v: 0,
      }
      if (description) activity.description = description
      if (priority) activity.priority = priority
      if (type === 'task') activity.dueDate = when
      else Object.assign(activity, { startAt: when, endAt: new Date(Date.parse(when) + 60 * 60 * 1000).toISOString() })
      if (link) activity.linkedTo = { entityType: link[0], entityId: entityId(link) }
      return activity
    },
  )

  const notes = NOTES.map(([entity, body, authorId, days], i) => ({
    _id: oid(KIND.note, i + 1),
    orgId: ORG_ID,
    entityType: entity[0],
    entityId: entityId(entity),
    body,
    authorId,
    ...stamps(days, 12 + (i % 6)),
    __v: 0,
  }))

  // The audit trail the backend would have written for the above (it logs leads, deals and new activities, not
  // contacts, companies or notes), and the notifications it would have sent.
  const logs = []
  const notifications = []
  const log = (userId, action, entityType, record, message, when) =>
    logs.push({
      _id: oid(KIND.log, logs.length + 1),
      orgId: ORG_ID,
      userId,
      entityType,
      entityId: record._id,
      message,
      kind: 'activity_log',
      action,
      createdAt: when,
      updatedAt: when,
      __v: 0,
    })
  const notify = (userId, entityType, record, message, when, read) =>
    notifications.push({
      _id: oid(KIND.notification, notifications.length + 1),
      orgId: ORG_ID,
      userId,
      entityType,
      entityId: record._id,
      message,
      kind: 'notification',
      read,
      createdAt: when,
      updatedAt: when,
      __v: 0,
    })
  for (const l of leads) log(l.ownerId, 'create', 'lead', l, `Created lead "${l.name}"`, l.createdAt)
  for (const d of deals) {
    log(d.ownerId, 'create', 'deal', d, `Created deal "${d.title}"`, d.createdAt)
    if (d.convertedFromLeadId) {
      const lead = leads.find((l) => l._id === d.convertedFromLeadId)
      log(lead.ownerId, 'convert', 'lead', lead, `Converted lead "${lead.name}" into a deal`, d.createdAt)
      notify(lead.ownerId, 'deal', d, `Lead "${lead.name}" was converted into a deal.`, d.createdAt, true)
    }
    if (d.closedAt) {
      const label = STAGES.find((s) => s.key === d.stageKey).label
      log(d.ownerId, 'move-stage', 'deal', d, `Moved deal "${d.title}" to ${label}`, d.closedAt)
      notify(
        d.ownerId,
        'deal',
        d,
        `Deal "${d.title}" was marked ${d.stageKey}.`,
        d.closedAt,
        Date.parse(d.closedAt) < now.getTime() - 10 * DAY,
      )
    }
  }
  for (const a of activities) log(a.assigneeId, 'create', 'activity', a, `Created ${a.type} "${a.title}"`, a.createdAt)
  logs.sort((a, b) => a.createdAt.localeCompare(b.createdAt))

  return {
    org,
    users: USERS,
    emailTemplates,
    companies,
    contacts,
    leads,
    deals,
    activities,
    notes,
    logs,
    notifications,
  }
}
