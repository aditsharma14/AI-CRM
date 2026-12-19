// @ts-check
// The lead brief's input: the minimal bundle sent to the AI service and the cache key that covers it.
import { createHash } from 'node:crypto'
import { domainToASCII } from 'node:url'

import Activity from '../models/Activity.js'
import Note from '../models/Note.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../schemas/ai.js').LeadBrief} LeadBrief */

/**
 * What the AI service receives (docs/ai.md lists each field).
 * @typedef {object} Bundle
 * @property {string} today
 * @property {{ name: string, company: string | null, companyDomain: string | null, status: string, score: number | null, source: string | null, createdAt: string }} lead
 * @property {Record<string, unknown>[]} history
 * @property {number} truncated
 */

export const HISTORY_LIMIT = 20
export const ITEM_CHARS = 1000
export const TITLE_CHARS = 200
export const BUNDLE_CHARS = 12_000
// A host name in its ASCII (punycode) form: dot-separated labels of letters, digits and inner hyphens, ending in a
// letter TLD or a punycode one.
const HOST_NAME = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

/**
 * @param {string} text
 * @param {number} max
 * @returns {string}
 */
const cut = (text, max) => (text.length > max ? text.slice(0, max) : text)

/**
 * The company's website as the AI service may allow it: the `domain` field, lower case and without a trailing dot,
 * only if it is a real host name (`пример.рф` is one, through its punycode form). Anything else, such as a URL with a
 * path, is not sent: the brief's only allowed link is this domain, so a junk value must not widen it.
 * @param {unknown} domain
 * @returns {string | null}
 */
function websiteOf(domain) {
  if (typeof domain !== 'string') return null
  const host = domain.trim().toLowerCase().replace(/\.$/, '')
  return /^[^\s/?#@:]+$/.test(host) && HOST_NAME.test(domainToASCII(host)) ? host : null
}

/**
 * The lead and up to 20 history items, newest first, within the size cap. Only these fields leave the API: the
 * lead's name, company name and website, status, score, source and creation date; per item its id, kind, type, title, text, date
 * and status. Never an email, a phone number, a user, or any other id.
 * @param {string} orgId
 * @param {any} lead A lean lead with companyId populated.
 * @returns {Promise<{ bundle: Bundle, versions: string[][] }>} versions: [id, updatedAt] per sent item (cache key).
 */
export async function buildBundle(orgId, lead) {
  const lead_ = /** @type {const} */ ('lead')
  const activityFilter = { orgId, 'linkedTo.entityType': lead_, 'linkedTo.entityId': lead._id }
  const noteFilter = { orgId, entityType: lead_, entityId: lead._id }
  const [activities, notes, activityCount, noteCount] = await Promise.all([
    Activity.find(activityFilter)
      .sort({ createdAt: -1 })
      .limit(HISTORY_LIMIT)
      .select('type title description dueDate startAt status createdAt updatedAt')
      .lean(),
    Note.find(noteFilter).sort({ createdAt: -1 }).limit(HISTORY_LIMIT).select('body createdAt updatedAt').lean(),
    Activity.countDocuments(activityFilter),
    Note.countDocuments(noteFilter),
  ])

  /** @type {{ id: string, kind: string, type?: string, title?: string, text: string, date: Date, status?: string, updatedAt: Date }[]} */
  const items = [
    ...activities.map((a) => ({
      id: String(a._id),
      kind: 'activity',
      type: a.type,
      title: a.title ? cut(a.title, TITLE_CHARS) : undefined,
      text: cut(a.description ?? '', ITEM_CHARS),
      date: a.dueDate ?? a.startAt ?? a.createdAt,
      status: a.status,
      updatedAt: a.updatedAt,
    })),
    ...notes.map((n) => ({
      id: String(n._id),
      kind: 'note',
      text: cut(n.body, ITEM_CHARS),
      date: n.createdAt,
      updatedAt: n.updatedAt,
    })),
  ].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())

  // Newest first until 20 items or the character cap: the oldest are the ones left out.
  const sent = []
  let chars = 0
  for (const item of items) {
    const size = (item.title ?? '').length + item.text.length
    if (sent.length === HISTORY_LIMIT || chars + size > BUNDLE_CHARS) break
    sent.push(item)
    chars += size
  }

  const bundle = {
    today: new Date().toISOString().slice(0, 10),
    lead: {
      name: lead.name,
      company: lead.companyId?.name ?? null,
      companyDomain: websiteOf(lead.companyId?.domain),
      status: lead.status,
      score: lead.score ?? null,
      source: lead.source ?? null,
      createdAt: new Date(lead.createdAt).toISOString(),
    },
    history: sent.map(({ updatedAt: _, date, ...item }) =>
      Object.fromEntries(
        Object.entries({ ...item, date: new Date(date).toISOString() }).filter(([, v]) => v !== undefined),
      ),
    ),
    truncated: activityCount + noteCount - sent.length,
  }
  return { bundle, versions: sent.map((item) => [item.id, new Date(item.updatedAt).toISOString()]) }
}

/**
 * sha256 of everything the brief depends on: the org, the lead (its id and last change), the company's website, each sent item's last
 * change, and the service's provider, model and prompt version. Same input, no second call; any edit or a new prompt makes a new key.
 * @param {string} orgId
 * @param {any} lead
 * @param {string | null} website The bundle's companyDomain: a company edit doesn't touch the lead's updatedAt.
 * @param {string[][]} versions
 * @param {import('../schemas/ai.js').AiInfo} info
 * @returns {string} hex digest
 */
export function cacheKey(orgId, lead, website, versions, info) {
  const input = [
    orgId,
    String(lead._id),
    new Date(lead.updatedAt).toISOString(),
    website,
    versions,
    info.provider,
    info.model,
    info.promptVersion,
  ]
  return createHash('sha256').update(JSON.stringify(input)).digest('hex')
}
