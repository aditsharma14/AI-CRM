// @ts-check
// The deal form's schema.
import { z } from 'zod'

import { CURRENCIES } from '../lib/constants.js'
import { dealValue, objectId, optionalEnum, optionalObjectId, requiredText, title } from './fragments.js'

export const dealSchema = z.object({
  title: title('Title is required'),
  value: dealValue('Value must be 0 or more'),
  stageKey: requiredText('Stage is required'),
  currency: optionalEnum(/** @type {[string, ...string[]]} */ (CURRENCIES)),
  companyId: optionalObjectId,
  contactIds: z.array(objectId).optional(),
  ownerId: optionalObjectId,
})
