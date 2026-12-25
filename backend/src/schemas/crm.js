// @ts-check
// Contact, company and note request schemas — validators plus z.infer input types.
import { z } from 'zod'

import {
  ifUpdatedAt,
  listQuery,
  objectId,
  optionalEmail,
  optionalEnum,
  optionalObjectId,
  optionalTitle,
  phone,
  title,
} from '../utils/validators.js'

export const contactCreate = z.object({
  name: title,
  email: optionalEmail,
  phone,
  title: optionalTitle,
  companyId: optionalObjectId,
  // At most 20 tags of 50 characters: a request can't hang a book of text on one contact.
  tags: z.array(z.string().trim().max(50)).max(20).optional(),
  // Accepted from everyone; the ownership policy drops it for members.
  ownerId: optionalObjectId,
})

export const contactUpdate = contactCreate.partial().extend({ ifUpdatedAt })

export const companyCreate = z.object({
  name: title,
  domain: z.string().trim().toLowerCase().max(200).optional(),
  industry: optionalTitle,
  size: optionalEnum(['1-10', '11-50', '51-200', '201-1000', '1000+']),
  ownerId: optionalObjectId,
})

export const companyUpdate = companyCreate.partial().extend({ ifUpdatedAt })

export const noteCreate = z.object({
  entityType: z.enum(['lead', 'contact', 'company', 'deal']),
  entityId: objectId,
  body: z.string().trim().min(1).max(5000),
})

// Only the text of a note is editable; what it's attached to is fixed.
export const noteUpdate = z.object({ body: z.string().trim().min(1).max(5000), ifUpdatedAt })

/** @typedef {z.infer<typeof contactCreate>} ContactCreateInput */
/** @typedef {z.infer<typeof companyCreate>} CompanyCreateInput */
/** @typedef {z.infer<typeof noteCreate>} NoteCreateInput */
/** @typedef {z.infer<typeof noteUpdate>} NoteUpdateInput */

// Shared by the route (listQuery) and the service (filterableFields/sortableFields).
export const contactList = {
  filters: { companyId: objectId.optional(), ownerId: objectId.optional() },
  sort: ['name', 'createdAt'],
  search: true,
}
export const contactListQuery = listQuery(contactList)

// Shared by the route (listQuery) and the service (filterableFields/sortableFields).
export const companyList = {
  filters: { ownerId: objectId.optional() },
  sort: ['name', 'createdAt'],
  search: true,
}
export const companyListQuery = listQuery(companyList)

// Shared by the route (listQuery) and the service (filterableFields/sortableFields).
export const noteList = {
  filters: { entityType: z.enum(['lead', 'contact', 'company', 'deal']).optional(), entityId: objectId.optional() },
  sort: ['createdAt'],
}
export const noteListQuery = listQuery(noteList)
