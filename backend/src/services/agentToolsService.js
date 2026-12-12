// @ts-check
// The chat agent's tools. The AI service proposes a call; this file runs it as the signed-in user, through the same
// services and policies as the HTTP routes (orgId from the token, ownership, permissions), so the agent can never see or
// do more than the user could. Read tools return a minimal shape (no emails, phones, owners or ids: the model refers to
// records by `ref`). Write tools never write: they freeze their arguments into an AgentAction for the user to confirm,
// and `executeAction` is the only place a confirmed one runs, through the normal services.
import AgentAction from '../models/AgentAction.js'
import { Company, Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'
import { missOrForbidden, scopeFor } from '../policies/ownership.js'
import { toolArgs } from '../schemas/agent.js'
import { badRequest, forbidden, notFound } from '../utils/http.js'
import { hasPermission } from '../utils/permissions.js'
import * as activities from './activitiesService.js'
import * as deals from './dealsService.js'
import * as insights from './insightsService.js'
import { crud as leads } from './leadsService.js'
import { crud as notes } from './notesService.js'
import { stageGroups } from './stageTotalsService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {'lead' | 'deal' | 'contact' | 'company'} RecordType */
/** @typedef {{ ok: true, result: unknown } | { ok: false, error: string }} ToolOutcome */

const MODELS = /** @type {Record<RecordType, import('mongoose').Model<Record<string, unknown>>>} */ (
  /** @type {unknown} */ ({ lead: Lead, deal: Deal, contact: Contact, company: Company })
)
const TITLE_MAX = 120
const clip = (/** @type {unknown} */ s, max = TITLE_MAX) => String(s ?? '').slice(0, max)

/**
 * The numbers the model uses for records in one request. `ref` 1 is the first record any tool returned. A ref the table
 * did not hand out resolves to nothing, so the model cannot name a record the user's own queries did not return.
 */
export class RefTable {
  constructor() {
    /** @type {{ type: RecordType, id: string, title: string }[]} */
    this.rows = []
  }

  /**
   * @param {RecordType} type
   * @param {unknown} id
   * @param {string} title
   * @returns {number}
   */
  add(type, id, title) {
    const key = String(id)
    const at = this.rows.findIndex((r) => r.type === type && r.id === key)
    if (at >= 0) return at + 1
    this.rows.push({ type, id: key, title })
    return this.rows.length
  }

  /**
   * @param {number} ref
   * @returns {{ type: RecordType, id: string, title: string } | undefined}
   */
  get(ref) {
    return this.rows[ref - 1]
  }
}

/**
 * A tool failure the model may read (and the user may see in the step chip): short, and never a stack or a query.
 * @param {unknown} err
 * @returns {string}
 */
export function safeMessage(err) {
  const e = /** @type {{ status?: number, message?: string }} */ (err)
  return typeof e?.status === 'number' && e.status < 500 && e.message ? clip(e.message, 200) : 'That step failed.'
}

/**
 * @param {AuthUser} actor
 * @param {'read' | 'write'} action
 * @returns {void}
 * @throws {import('../utils/http.js').AppError} 403
 */
function need(actor, action) {
  if (!hasPermission(actor.role, 'crm', action)) throw forbidden(`Your role cannot ${action} CRM records.`)
}

/**
 * @param {RefTable} refs
 * @param {number} ref
 * @param {RecordType[]} allowed
 * @returns {{ type: RecordType, id: string, title: string }}
 */
function resolve(refs, ref, allowed) {
  const row = refs.get(ref)
  if (!row) throw notFound(`There is no record numbered ${ref} in this conversation. Search for it first.`)
  if (!allowed.includes(row.type)) throw badRequest(`Record ${ref} is a ${row.type}, not a ${allowed.join(' or ')}.`)
  return row
}

/**
 * @param {unknown} d
 * @returns {string | undefined}
 */
const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : undefined)

/**
 * @param {AuthUser} actor
 * @param {RefTable} refs
 * @param {{ query: string, types?: RecordType[] }} args
 * @returns {Promise<{ ref: number, type: RecordType, title: string }[]>}
 */
async function searchRecords(actor, refs, args) {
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
 * @param {RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
async function getLead(actor, refs, args) {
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
 * @param {RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
async function getDeal(actor, refs, args) {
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
 * @param {RefTable} refs
 * @param {{ ref: number }} args
 * @returns {Promise<Record<string, unknown> | Record<string, unknown>[]>}
 */
async function listActivities(actor, refs, args) {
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
async function pipelineSummary(actor) {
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

/**
 * Freezes a proposal. The target is checked now (it exists in the org and the user may change it) so an impossible
 * request fails before a card is shown; `executeAction` checks again at confirm time, because roles and owners change.
 * @param {AuthUser} actor
 * @param {{ tool: string, args: Record<string, unknown>, summary: string }} proposal
 * @param {{ threadId?: import('mongoose').Types.ObjectId }} where
 * @param {number} ttlMs
 * @returns {Promise<{ action: { _id: unknown, summary: string }, result: Record<string, unknown> }>}
 */
async function propose(actor, proposal, where, ttlMs) {
  const action = await AgentAction.create({
    orgId: actor.orgId,
    userId: actor.id,
    threadId: where.threadId,
    tool: proposal.tool,
    args: proposal.args,
    summary: clip(proposal.summary, 300),
    expiresAt: new Date(Date.now() + ttlMs),
  })
  return { action, result: { proposed: true, summary: action.summary, expiresInMinutes: Math.round(ttlMs / 60_000) } }
}

/**
 * @param {AuthUser} actor
 * @param {RecordType} type
 * @param {string} id
 * @returns {Promise<void>}
 */
async function mustBeWritable(actor, type, id) {
  const Model = MODELS[type]
  const doc = await Model.findOne({ _id: id, orgId: actor.orgId, ...scopeFor(actor, type, 'write') })
    .select('_id')
    .lean()
  if (!doc) throw await missOrForbidden(Model, actor, id)
}

/**
 * @typedef {object} ToolContext
 * @property {RefTable} refs
 * @property {import('mongoose').Types.ObjectId} [threadId]
 * @property {number} ttlMs
 * @property {string[]} proposed Filled with the ids of the actions this run created.
 */

/** @type {Record<string, (actor: AuthUser, ctx: ToolContext, args: any) => Promise<unknown>>} */
const handlers = {
  search_records: (actor, ctx, args) => searchRecords(actor, ctx.refs, args),
  get_lead: (actor, ctx, args) => getLead(actor, ctx.refs, args),
  get_deal: (actor, ctx, args) => getDeal(actor, ctx.refs, args),
  list_activities: (actor, ctx, args) => listActivities(actor, ctx.refs, args),
  pipeline_summary: (actor) => pipelineSummary(actor),

  async create_note(actor, ctx, args) {
    need(actor, 'write')
    const target = resolve(ctx.refs, args.ref, ['lead', 'deal', 'contact', 'company'])
    // A note on a record is allowed to anyone who can write CRM data (the notes service sets the author), but the
    // record must be in the org: the existence check is the scoped read below.
    if (!(await MODELS[target.type].exists({ _id: target.id, orgId: actor.orgId }))) throw notFound('Record not found.')
    const { action, result } = await propose(
      actor,
      {
        tool: 'create_note',
        args: { entityType: target.type, entityId: target.id, body: args.text },
        summary: `Add a note to ${target.type} "${target.title}": ${clip(args.text, 80)}`,
      },
      ctx,
      ctx.ttlMs,
    )
    ctx.proposed.push(String(action._id))
    return result
  },

  async create_activity(actor, ctx, args) {
    need(actor, 'write')
    const target = resolve(ctx.refs, args.ref, ['lead', 'deal', 'contact', 'company'])
    if (!(await MODELS[target.type].exists({ _id: target.id, orgId: actor.orgId }))) throw notFound('Record not found.')
    const { action, result } = await propose(
      actor,
      {
        tool: 'create_activity',
        args: {
          type: args.type,
          title: args.title,
          ...(args.dueDate ? { dueDate: args.dueDate } : {}),
          linkedTo: { entityType: target.type, entityId: target.id },
        },
        summary: `Create a ${args.type} "${clip(args.title, 80)}" for ${target.type} "${target.title}"`,
      },
      ctx,
      ctx.ttlMs,
    )
    ctx.proposed.push(String(action._id))
    return result
  },

  async move_deal_stage(actor, ctx, args) {
    need(actor, 'write')
    const target = resolve(ctx.refs, args.ref, ['deal'])
    await mustBeWritable(actor, 'deal', target.id)
    const { stages } = await deals.pipelineOf(actor.orgId)
    const wanted = String(args.stage).trim().toLowerCase()
    const stage = stages.find((s) => s.key.toLowerCase() === wanted || String(s.label).toLowerCase() === wanted)
    if (!stage)
      throw badRequest(
        `"${clip(args.stage, 60)}" is not a stage. The stages are: ${stages.map((s) => s.label).join(', ')}.`,
      )
    const { action, result } = await propose(
      actor,
      {
        tool: 'move_deal_stage',
        args: { dealId: target.id, stageKey: stage.key },
        summary: `Move deal "${target.title}" to ${stage.label}`,
      },
      ctx,
      ctx.ttlMs,
    )
    ctx.proposed.push(String(action._id))
    return result
  },
}

export const TOOL_NAMES = Object.keys(handlers)

/**
 * Runs one proposed call. Never throws for a bad call or a refused one: the failure is the result the model reads.
 * @param {AuthUser} actor
 * @param {ToolContext} ctx
 * @param {{ name: string, args: unknown }} call
 * @returns {Promise<ToolOutcome>}
 */
export async function runTool(actor, ctx, call) {
  const schema = /** @type {Record<string, import('zod').ZodType>} */ (toolArgs)[call.name]
  const handler = handlers[call.name]
  if (!schema || !handler) return { ok: false, error: `There is no tool called "${clip(call.name, 40)}".` }
  const parsed = schema.safeParse(call.args)
  if (!parsed.success) {
    const first = parsed.error.issues[0]
    return { ok: false, error: `Invalid arguments: ${first?.path.join('.') || 'args'}: ${first?.message}` }
  }
  try {
    return { ok: true, result: await handler(actor, ctx, parsed.data) }
  } catch (err) {
    return { ok: false, error: safeMessage(err) }
  }
}

/**
 * Runs a confirmed action as the confirming user, through the normal services: permission, ownership, references in the
 * org and the audit entry and outbox event all happen there, exactly as for a request to the route.
 * @param {AuthUser} actor
 * @param {{ tool: string, args: any }} action
 * @returns {Promise<{ recordType: string, recordId: string }>}
 * @throws {import('../utils/http.js').AppError} 403, 404, 400, 409 from the service
 */
export async function executeAction(actor, action) {
  need(actor, 'write')
  const a = action.args
  if (action.tool === 'move_deal_stage') {
    const deal = await deals.moveStage(actor, a.dealId, a.stageKey)
    return { recordType: 'deal', recordId: String(deal._id) }
  }
  if (action.tool === 'create_note') {
    const note = await notes.create(actor, { entityType: a.entityType, entityId: a.entityId, body: a.body })
    return { recordType: 'note', recordId: String(note._id) }
  }
  if (action.tool === 'create_activity') {
    const activity = await activities.create(actor, {
      type: a.type,
      title: a.title,
      ...(a.dueDate ? { dueDate: new Date(a.dueDate) } : {}),
      linkedTo: a.linkedTo,
    })
    return { recordType: 'activity', recordId: String(activity._id) }
  }
  throw badRequest('Unknown action.')
}
