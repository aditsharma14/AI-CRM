// @ts-check
// Integrations form schemas: a webhook endpoint, and the column mapping of a CSV import.
import { z } from 'zod'

import { WEBHOOK_EVENTS } from '../lib/constants.js'
import { optional, requiredText } from './fragments.js'

export const webhookSchema = z.object({
  url: requiredText('URL is required').max(2048, 'URL must be at most 2048 characters'),
  events: z.array(z.enum([...WEBHOOK_EVENTS, '*'])).min(1, 'Choose at least one event'),
  description: z.string().trim().max(200, 'Description must be at most 200 characters').optional(),
})

const column = optional(z.string().max(200))

export const importMappingSchema = z.object({
  name: requiredText('Choose the column that holds the name').max(200),
  email: column,
  phone: column,
  source: column,
  title: column,
  domain: column,
  industry: column,
  size: column,
})
