// @ts-check
// Request schemas for CSV import and export. The mapping's keys are the importable fields and nothing else: a column
// can never be mapped to ownerId or orgId (a file does not get to choose who owns a record).
import { z } from 'zod'

import { objectId } from '../utils/validators.js'

const header = z.string().min(1).max(200)

export const importUploadQuery = z
  .object({ resource: z.enum(['lead', 'contact', 'company']), filename: z.string().trim().max(200).optional() })
  .strict()

export const importMapping = z
  .object({
    name: header,
    email: header.optional(),
    phone: header.optional(),
    source: header.optional(),
    title: header.optional(),
    domain: header.optional(),
    industry: header.optional(),
    size: header.optional(),
  })
  .strict()

export const importPreview = z.object({ mapping: importMapping }).strict()
export const importApply = z.object({ mapping: importMapping, dryRun: z.boolean().optional() }).strict()

export const exportParam = z.object({ resource: z.enum(['leads', 'contacts', 'companies']) })
export const exportQuery = z.object({ ownerId: z.union([z.literal('me'), objectId]).optional() }).strict()

/** @typedef {z.infer<typeof importMapping>} ImportMapping */
/** @typedef {z.infer<typeof exportQuery>} ExportQuery */
