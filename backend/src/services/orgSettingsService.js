// @ts-check
// Org settings that are not members: the pipeline stages and the email templates.
import mongoose from 'mongoose'

import Deal from '../models/Deal.js'
import DealStageTotal from '../models/DealStageTotal.js'
import Organization from '../models/Organization.js'
import { conflict, notFound } from '../utils/http.js'
import { closesOf } from '../utils/pipeline.js'
import { logAdmin } from './activityLogService.js'
import { emitEvent } from './outboxService.js'

/** @typedef {import('../types/index.js').Role} Role */
/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {InstanceType<typeof Organization>} OrgDoc */
/** @typedef {import('../utils/http.js').AppError} AppError */

/**
 * @param {string} orgId
 * @returns {Promise<OrgDoc['pipelineStages']>}
 * @throws {AppError} 404
 */
export async function getPipelineStages(orgId) {
  const org = await Organization.findById(orgId).select('pipelineStages')
  if (!org) throw notFound('Organization not found.')
  return org.pipelineStages
}

/**
 * @param {AuthUser} actor
 * @param {import('../schemas/org.js').PipelineStagesInput} stages
 * @returns {Promise<OrgDoc['pipelineStages']>}
 * @throws {AppError} 404
 */
export async function updatePipelineStages(actor, stages) {
  const orgId = actor.orgId
  // Stored flagged: a client that doesn't know `closes` and sends won/lost gets them flagged, so the key fallback is
  // never needed for an org that has saved its pipeline. A flag the client sent (null included) is kept as sent.
  const flagged = stages.map((stage) => {
    const closes = closesOf(stage)
    return closes === null && stage.closes === undefined ? stage : { ...stage, closes }
  })
  // One transaction: read the stages, refuse to drop one that holds deals, write the new list and bump the revision.
  // A deal entering a stage at the same time writes the revision too (dealsService.claimStage), so of the two one
  // conflicts and the transaction reruns it against the other's result.
  return Organization.db.transaction(async (session) => {
    const current = await Organization.findById(orgId).select('pipelineStages').session(session)
    if (!current) throw notFound('Organization not found.')
    const kept = new Set(flagged.map((s) => s.key))
    const removed = current.pipelineStages.map((s) => s.key).filter((key) => !kept.has(key))
    // A stage that stays but changes what it closes would leave its deals won or lost in a stage that no longer closes (or
    // open in one that now does), and the reports count by status: refused like a removal (audit R2-04).
    const nextCloses = new Map(flagged.map((s) => [s.key, closesOf(s)]))
    const reclassified = current.pipelineStages
      .filter((s) => nextCloses.has(s.key) && closesOf(s) !== nextCloses.get(s.key))
      .map((s) => s.key)
    /**
     * @param {string[]} keys
     * @returns {Promise<string>} The stages among `keys` that hold deals, with their counts.
     */
    const heldIn = async (keys) => {
      const held = await Deal.aggregate([
        { $match: { orgId: new mongoose.Types.ObjectId(String(orgId)), stageKey: { $in: keys } } },
        { $group: { _id: '$stageKey', deals: { $sum: 1 } } },
        { $sort: { _id: 1 } },
      ]).session(session)
      return held.map((h) => `"${h._id}" has ${h.deals} deal${h.deals === 1 ? '' : 's'}`).join(', ')
    }
    if (reclassified.length) {
      const list = await heldIn(reclassified)
      if (list) throw conflict(`Move the deals out before changing what a stage closes: ${list}.`, 'STAGE_IN_USE')
    }
    if (removed.length) {
      const list = await heldIn(removed)
      if (list) throw conflict(`Move the deals out before removing the stage: ${list}.`, 'STAGE_IN_USE')
      // Only empty stages get here, so their counter rows are all zero: leave nothing behind.
      await DealStageTotal.deleteMany({ orgId, stageKey: { $in: removed } }, { session })
    }
    const org = await Organization.findByIdAndUpdate(
      orgId,
      { pipelineStages: flagged, $inc: { pipelineRev: 1 } },
      { returnDocument: 'after', runValidators: true, session, select: '+pipelineRev' },
    )
    if (!org) throw notFound('Organization not found.')
    // The stage list is announced in the same transaction as it is written (outboxService).
    await emitEvent(
      {
        orgId,
        type: 'pipeline.updated',
        aggregateType: 'pipeline',
        aggregateId: orgId,
        version: org.pipelineRev,
        payload: { stages: org.pipelineStages },
      },
      { session },
    )
    await logAdmin(
      {
        orgId,
        userId: actor.id,
        action: 'pipeline_update',
        entityType: 'pipeline',
        entityId: orgId,
        message: `Updated the pipeline stages (${org.pipelineStages.map((s) => s.key).join(', ')})`,
      },
      { session },
    )
    return org.pipelineStages
  })
}

// ---- Email templates ----

/**
 * @param {AuthUser} actor
 * @param {string} entityId
 * @param {string} action
 * @param {string} message
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<void>}
 */
const logTemplate = (actor, entityId, action, message, session) =>
  logAdmin(
    { orgId: actor.orgId, userId: actor.id, action, entityType: 'email_template', entityId, message },
    { session },
  )

/**
 * @param {string} orgId
 * @returns {Promise<OrgDoc['emailTemplates']>}
 * @throws {AppError} 404
 */
export async function listEmailTemplates(orgId) {
  const org = await Organization.findById(orgId).select('emailTemplates')
  if (!org) throw notFound('Organization not found.')
  return org.emailTemplates
}

/**
 * @param {AuthUser} actor
 * @param {import('../schemas/org.js').EmailTemplateInput} template
 * @returns {Promise<OrgDoc['emailTemplates'][number] | undefined>} The new template.
 * @throws {AppError} 404
 */
export async function createEmailTemplate(actor, template) {
  return Organization.db.transaction(async (session) => {
    const org = await Organization.findByIdAndUpdate(
      actor.orgId,
      { $push: { emailTemplates: template } },
      { returnDocument: 'after', session },
    )
    if (!org) throw notFound('Organization not found.')
    const created = org.emailTemplates.at(-1)
    if (created)
      await logTemplate(
        actor,
        String(created._id),
        'email_template_create',
        `Created email template "${created.name}"`,
        session,
      )
    return created
  })
}

/**
 * @param {AuthUser} actor
 * @param {string} templateId
 * @param {import('../schemas/org.js').EmailTemplateUpdateInput} updates
 * @returns {Promise<OrgDoc['emailTemplates'][number]>}
 * @throws {AppError} 404
 */
export async function updateEmailTemplate(actor, templateId, updates) {
  return Organization.db.transaction(async (session) => {
    const org = await Organization.findOne({ _id: actor.orgId, 'emailTemplates._id': templateId }).session(session)
    if (!org) throw notFound('Email template not found.')
    const template = org.emailTemplates.id(templateId)
    // Unreachable for the same reason as in updateTeam; narrows the type.
    if (!template) throw notFound('Email template not found.')
    Object.assign(template, updates)
    await org.save({ session })
    await logTemplate(actor, templateId, 'email_template_update', `Updated email template "${template.name}"`, session)
    return template
  })
}

/**
 * @param {AuthUser} actor
 * @param {string} templateId
 * @returns {Promise<void>}
 * @throws {AppError} 404
 */
export async function deleteEmailTemplate(actor, templateId) {
  await Organization.db.transaction(async (session) => {
    // Same as deleteTeam: an unknown template id is a 404, not a no-op.
    const org = await Organization.findOneAndUpdate(
      { _id: actor.orgId, 'emailTemplates._id': templateId },
      { $pull: { emailTemplates: { _id: templateId } } },
      { session },
    )
    if (!org) throw notFound('Email template not found.')
    const name = org.emailTemplates.id(templateId)?.name ?? 'a template'
    await logTemplate(actor, templateId, 'email_template_delete', `Deleted email template "${name}"`, session)
  })
}

// ---- "Me" — the signed-in user's own profile ----
