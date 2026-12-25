// @ts-check
// What a delete does to the records that point at the deleted one (plan 80 D7, D8, ADR 0040): they stop pointing, in the
// delete's own transaction, so a lead never keeps the id of a company that is gone and a conversion never fails on it.
// Notes and activities are a different case (they go with their parent: dependentsService). Counts say how many it touches.
import { Contact, Lead } from '../models/CRM.js'
import Deal from '../models/Deal.js'

/** @typedef {'lead' | 'contact' | 'company' | 'deal'} ParentType */

/**
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {ParentType} type
 * @param {string | import('mongoose').Types.ObjectId} id
 * @param {import('mongoose').ClientSession} session
 * @returns {Promise<Record<string, number>>} How many records of each kind were unlinked.
 */
export async function unlinkReferences(orgId, type, id, session) {
  /** @type {Record<string, number>} */
  const out = {}
  if (type === 'company') {
    for (const [key, model] of /** @type {const} */ ([
      ['leads', Lead],
      ['contacts', Contact],
      ['deals', Deal],
    ]))
      out[key] = (
        await /** @type {import('mongoose').Model<unknown>} */ (model).updateMany(
          { orgId, companyId: id },
          { $unset: { companyId: '' } },
          { session },
        )
      ).modifiedCount
  } else if (type === 'contact') {
    out.deals = (
      await Deal.updateMany({ orgId, contactIds: id }, { $pull: { contactIds: id } }, { session })
    ).modifiedCount
  } else if (type === 'deal') {
    out.leads = (
      await Lead.updateMany({ orgId, convertedToDealId: id }, { $unset: { convertedToDealId: '' } }, { session })
    ).modifiedCount
  } else if (type === 'lead') {
    out.deals = (
      await Deal.updateMany({ orgId, convertedFromLeadId: id }, { $unset: { convertedFromLeadId: '' } }, { session })
    ).modifiedCount
  }
  return out
}

/**
 * How many records a delete of this company or contact will unlink, for the delete dialog.
 * @param {string | import('mongoose').Types.ObjectId} orgId
 * @param {'company' | 'contact'} type
 * @param {string} id
 * @returns {Promise<Record<string, number>>}
 */
export async function linkCounts(orgId, type, id) {
  if (type === 'contact') return { deals: await Deal.countDocuments({ orgId, contactIds: id }) }
  const [leads, contacts, deals] = await Promise.all([
    Lead.countDocuments({ orgId, companyId: id }),
    Contact.countDocuments({ orgId, companyId: id }),
    Deal.countDocuments({ orgId, companyId: id }),
  ])
  return { leads, contacts, deals }
}
