// @ts-check
// The deal form's schema.
import { z } from 'zod'

import { money, requiredText, title } from './fragments.js'

export const dealSchema = z.object({
  title: title('Title is required'),
  value: money('Value must be 0 or more'),
  stageKey: requiredText('Stage is required'),
})
