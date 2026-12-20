// @ts-check
// Settings form schemas: the org, invites, email templates, the profile and the password change.
import { z } from 'zod'

import { CURRENCIES } from '../lib/constants.js'
import { email, passwordRule, personName, requiredText, TEMPLATE_BODY_MAX, title } from './fragments.js'

export const orgSchema = z.object({
  name: title('Organization name is required').min(2, 'Organization name is required'),
  currency: z.enum(CURRENCIES),
})

export const inviteSchema = z.object({ email, role: z.enum(['admin', 'manager', 'member']) })

export const templateSchema = z.object({
  name: title('Name is required'),
  subject: title('Subject is required'),
  body: requiredText('Body is required').max(TEMPLATE_BODY_MAX, `Must be at most ${TEMPLATE_BODY_MAX} characters`),
})

export const teamSchema = z.object({ name: title('Team name is required') })

// The stage editor only renames: key, order and closes travel unchanged, so the API still sees the whole stage list.
export const stagesSchema = z.object({
  stages: z.array(
    z.object({
      key: z.string(),
      label: title('Stage name is required'),
      order: z.number(),
      closes: z.enum(['won', 'lost']).nullable().optional(),
    }),
  ),
})

export const profileSchema = z.object({ name: personName('Name is required') })

export const passwordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: passwordRule,
    confirmPassword: z.string().min(1, 'Please confirm your new password'),
  })
  .refine((v) => v.newPassword === v.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
