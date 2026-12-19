// @ts-check
// The page-only writes the API makes idempotent (convert, move-stage, the brief), each sent through idempotent() with
// its own key. Creates go through client.js's createRecord, which useCrudQuery (in the entry chunk) needs.
import { api, idempotent } from './client.js'

/**
 * @param {string} id
 * @returns {Promise<unknown>} The new deal.
 */
export async function convertLead(id) {
  return (await idempotent((config) => api.post(`/leads/${id}/convert`, undefined, config))).data.data
}

/**
 * `fields` (the dialog's other edits, without the stage) are saved in the same transaction as the move.
 * @param {{ id: string, stageKey: string, fields?: Record<string, unknown> }} move
 * @returns {Promise<unknown>} The moved deal.
 */
export async function moveStage({ id, stageKey, fields }) {
  const body = fields ? { stageKey, fields } : { stageKey }
  return (await idempotent((config) => api.patch(`/deals/${id}/move-stage`, body, config))).data.data
}

/**
 * The whole response: 200 carries a cached brief, 202 a jobId to poll.
 * @param {string} leadId
 * @param {boolean} [refresh]
 * @returns {Promise<import('axios').AxiosResponse>}
 */
export function requestBrief(leadId, refresh) {
  return idempotent((config) => api.post(`/ai/leads/${leadId}/brief`, refresh ? { refresh: true } : {}, config))
}
