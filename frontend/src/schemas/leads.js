// @ts-check
// The lead form's schema.
import { z } from 'zod'

import { WRITABLE_LEAD_STATUSES } from '../lib/constants.js'
import { optionalEmail, optionalTitle, phone, title } from './fragments.js'

export const leadSchema = z.object({
  name: title('Name is required'),
  email: optionalEmail,
  phone,
  source: optionalTitle,
  status: z.enum(WRITABLE_LEAD_STATUSES).optional(),
})
