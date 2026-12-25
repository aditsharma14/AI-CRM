// @ts-check
// "Email this lead" (D20): an org's email template, filled with the lead's details, as a mailto: link. It opens the user's own
// mail app, so it needs no email provider and sends nothing from the server.

/** @typedef {{ name?: string, email?: string, phone?: string, companyId?: { name?: string } | string | null }} LeadLike */

/**
 * @param {string} text A template's subject or body; {{name}}, {{company}}, {{email}} and {{phone}} are filled in.
 * @param {LeadLike} lead
 * @returns {string}
 */
export function fillTemplate(text, lead) {
  const company = typeof lead.companyId === 'object' && lead.companyId ? (lead.companyId.name ?? '') : ''
  /** @type {Record<string, string>} */
  const values = { name: lead.name ?? '', company, email: lead.email ?? '', phone: lead.phone ?? '' }
  return text.replace(
    /\{\{(name|company|email|phone)\}\}/g,
    (/** @type {string} */ _, /** @type {string} */ key) => values[key] ?? '',
  )
}

/**
 * @param {LeadLike} lead
 * @param {{ subject: string, body: string }} template
 * @returns {string | null} The link, or null when the lead has no address to write to.
 */
export function mailtoFor(lead, template) {
  if (!lead.email) return null
  const query = new URLSearchParams({
    subject: fillTemplate(template.subject, lead),
    body: fillTemplate(template.body, lead),
  })
  // URLSearchParams writes a space as "+", which a mail app would show literally in a mailto: link.
  return `mailto:${encodeURIComponent(lead.email)}?${query.toString().replaceAll('+', '%20')}`
}
