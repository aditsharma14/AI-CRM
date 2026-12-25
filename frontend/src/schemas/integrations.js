// @ts-check
// Integrations form schemas: a webhook endpoint, and the column mapping of a CSV import.
import { z } from 'zod'

import { WEBHOOK_EVENTS } from '../lib/constants.js'
import { requiredText } from './fragments.js'

export const webhookSchema = z.object({
  url: requiredText('URL is required').max(2048, 'URL must be at most 2048 characters'),
  events: z.array(z.enum([...WEBHOOK_EVENTS, '*'])).min(1, 'Choose at least one event'),
  description: z.string().trim().max(200, 'Description must be at most 200 characters').optional(),
})

// A column that was not chosen is left out of the mapping (the backend's mapping refuses a blank one), unlike a form field, where a blank is kept.
const column = z.preprocess((v) => (v === '' ? undefined : v), z.string().max(200).optional())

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
