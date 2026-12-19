// @ts-check
// The agent's read tools: they run as the user, through the same scoped queries as the routes, and number what they return.
import * as activities from './activitiesService.js'
import { clip, day, need, resolve } from './agentToolSupport.js'
import * as deals from './dealsService.js'
import * as insights from './insightsService.js'
import { crud as leads } from './leadsService.js'
import { stageGroups } from './stageTotalsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('./agentToolSupport.js').RecordType} RecordType */

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ query: string, types?: RecordType[] }} args
 * @returns {Promise<{ ref: number, type: RecordType, title: string }[]>}
 */
export async function searchRecords(actor, refs, args) {
  need(actor, 'read')
  const found = await insights.search(String(actor.orgId), args.query, 5)
  const wanted = args.types ?? ['lead', 'deal', 'contact', 'company']
  /** @type {{ ref: number, type: RecordType, title: string }[]} */
  const out = []
  /** @type {[RecordType, { _id: unknown, name?: string | null, title?: string | null }[]][]} */
  const groups = [
    ['lead', found.leads],
    ['deal', found.deals],
    ['contact', found.contacts],
    ['company', found.companies],
  ]
  for (const [type, rows] of groups) {
    if (!wanted.includes(type)) continue
    for (const row of rows) {
      const title = clip(row.name ?? row.title)
      out.push({ ref: refs.add(type, row._id, title), type, title })
    }
  }
  return out
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function getLead(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['lead'])
  const lead = await leads.getById(actor, row.id)
  return {
    ref: args.ref,
    type: 'lead',
    title: clip(lead.name),
    status: lead.status,
    score: lead.score ?? null,
    source: lead.source ? clip(lead.source, 60) : null,
    createdAt: day(lead.createdAt),
  }
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function getDeal(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['deal'])
  const deal = await deals.getById(actor, row.id)
  return {
    ref: args.ref,
    type: 'deal',
    title: clip(deal.title),
    stage: deal.stageKey,
    status: deal.status,
    value: deal.value,
    currency: deal.currency,
    createdAt: day(deal.createdAt),
  }
}

/**
 * @param {AuthUser} actor
 * @param {import('./agentToolSupport.js').RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
export async function listActivities(actor, refs, args) {
  need(actor, 'read')
  const row = resolve(refs, args.ref, ['lead', 'deal', 'contact', 'company'])
  const { items } = await activities.list(actor, { page: 1, limit: 10, entityType: row.type, entityId: row.id })
  return items.map((a) => ({
    type: a.type,
    title: clip(a.title),
    status: a.status,
    due: day(a.dueDate ?? a.startAt),
  }))
}

/**
 * @param {AuthUser} actor
 * @returns {Promise<Record<string, unknown>>}
 */
export async function pipelineSummary(actor) {
  need(actor, 'read')
  const [{ stages }, groups] = await Promise.all([deals.pipelineOf(actor.orgId), stageGroups(actor.orgId)])
  return {
    stages: stages.map((s) => {
      const mine = groups.filter((g) => g._id.stageKey === s.key)
      return {
        key: s.key,
        name: clip(s.label, 60),
        count: mine.reduce((n, g) => n + g.count, 0),
        value: mine.map((g) => ({ currency: g._id.currency, total: g.value })),
      }
    }),
  }
}
