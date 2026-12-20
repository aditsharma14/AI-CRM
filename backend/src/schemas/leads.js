// @ts-check
// Lead request schemas — the validators and, via z.infer, the service input types.
import { z } from 'zod'

import { listQuery, objectId, optionalEmail, optionalObjectId, phone } from '../utils/validators.js'

// What a client may write. `converted` is not one of them: only the convert action sets it (it also makes the deal), so a
// client can't mark a lead converted with no deal behind it. It stays a value to filter and to read (leadList below).
const WRITABLE_STATUSES = /** @type {const} */ (['new', 'contacted', 'qualified', 'unqualified'])

export const leadCreate = z.object({
  name: z.string().trim().min(1),
  email: optionalEmail,
  phone,
  source: z.string().trim().optional(),
  status: z.enum(WRITABLE_STATUSES).optional(),
  companyId: optionalObjectId,
  // Accepted from everyone; the ownership policy drops it for members.
  ownerId: optionalObjectId,
})

export const leadUpdate = leadCreate.partial()

// The client sends no body at all on a plain convert — the whole object
// is optional, not just its fields (convertToDeal defaults it to {}).
export const leadConvert = z
  .object({ title: z.string().trim().optional(), value: z.number().min(0).optional(), stageKey: z.string().optional() })
  .optional()

/** @typedef {z.infer<typeof leadCreate>} LeadCreateInput */
/** @typedef {z.infer<typeof leadUpdate>} LeadUpdateInput */
/** @typedef {NonNullable<z.infer<typeof leadConvert>>} LeadConvertInput */

// Shared by the route (listQuery) and the service (filterableFields/sortableFields).
export const leadList = {
  filters: {
    status: z.enum(['new', 'contacted', 'qualified', 'unqualified', 'converted']).optional(),
    ownerId: objectId.optional(),
    companyId: objectId.optional(),
  },
  sort: ['name', 'score', 'createdAt'],
  search: true,
  cursor: true,
}
export const leadListQuery = listQuery(leadList)
/** @typedef {z.infer<typeof leadListQuery>} LeadListQuery */
