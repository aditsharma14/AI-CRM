// @ts-check
// The agent's tool registry: read tools answer at once, write tools only propose (a confirm card), and
// executeAction runs a confirmed proposal as the confirming user. Support is agentToolSupport, reads agentReadTools.
import AgentAction from '../models/AgentAction.js'
import { missOrForbidden, scopeFor } from '../policies/ownership.js'
import { toolArgs } from '../schemas/agent.js'
import { badRequest, notFound } from '../utils/http.js'
import * as activities from './activitiesService.js'
import { getDeal, getLead, listActivities, pipelineSummary, searchRecords } from './agentReadTools.js'
import { clip, MODELS, need, resolve, safeMessage } from './agentToolSupport.js'
import * as deals from './dealsService.js'
import { crud as notes } from './notesService.js'

export { RefTable, safeMessage } from './agentToolSupport.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('./agentToolSupport.js').RecordType} RecordType */
/** @typedef {import('./agentToolSupport.js').ToolOutcome} ToolOutcome */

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
 * @property {import('./agentToolSupport.js').RefTable} refs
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
 * @param {{ session?: import('mongoose').ClientSession }} [options] The confirm's transaction: the write joins it.
 * @returns {Promise<{ recordType: string, recordId: string }>}
 * @throws {import('../utils/http.js').AppError} 403, 404, 400, 409 from the service
 */
export async function executeAction(actor, action, { session } = {}) {
  need(actor, 'write')
  const a = action.args
  if (action.tool === 'move_deal_stage') {
    const deal = await deals.moveStage(actor, a.dealId, a.stageKey, undefined, undefined, { session })
    return { recordType: 'deal', recordId: String(deal._id) }
  }
  if (action.tool === 'create_note') {
    const note = await notes.create(
      actor,
      { entityType: a.entityType, entityId: a.entityId, body: a.body },
      { session },
    )
    return { recordType: 'note', recordId: String(note._id) }
  }
  if (action.tool === 'create_activity') {
    const activity = await activities.create(
      actor,
      {
        type: a.type,
        title: a.title,
        ...(a.dueDate ? { dueDate: new Date(a.dueDate) } : {}),
        linkedTo: a.linkedTo,
      },
      { session },
    )
    return { recordType: 'activity', recordId: String(activity._id) }
  }
  throw badRequest('Unknown action.')
}
