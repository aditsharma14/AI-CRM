// @ts-check
// The contact and company form schemas.
import { z } from 'zod'

import {
  optionalEmail,
  optionalEnum,
  optionalObjectId,
  optionalTitle,
  phone,
  requiredText,
  title,
} from './fragments.js'

export const NOTE_MAX = 5000

export const noteSchema = z.object({
  body: requiredText('Write a note first').max(NOTE_MAX, `A note can be at most ${NOTE_MAX} characters`),
})

export const COMPANY_SIZES = /** @type {const} */ (['1-10', '11-50', '51-200', '201-1000', '1000+'])

export const contactSchema = z.object({
  name: title('Name is required'),
  email: optionalEmail,
  phone,
  title: optionalTitle,
  companyId: optionalObjectId,
  ownerId: optionalObjectId,
})

export const companySchema = z.object({
  name: title('Name is required'),
  domain: optionalTitle,
  industry: optionalTitle,
  size: optionalEnum(COMPANY_SIZES),
  ownerId: optionalObjectId,
})
