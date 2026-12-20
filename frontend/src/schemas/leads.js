// @ts-check
// The lead form's schema.
import { z } from 'zod'

import { WRITABLE_LEAD_STATUSES } from '../lib/constants.js'
import { optionalEmail, optionalText, phone, requiredText } from './fragments.js'

export const leadSchema = z.object({
  name: requiredText('Name is required'),
  email: optionalEmail,
  phone,
  source: optionalText,
  status: z.enum(WRITABLE_LEAD_STATUSES).optional(),
})
