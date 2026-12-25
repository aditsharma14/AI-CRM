// @ts-check
// The deal form's schema.
import { z } from 'zod'

import { dealValue, requiredText, title } from './fragments.js'

export const dealSchema = z.object({
  title: title('Title is required'),
  value: dealValue('Value must be 0 or more'),
  stageKey: requiredText('Stage is required'),
})
