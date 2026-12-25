// @ts-check
// Org admin and "me" request schemas — validators plus z.infer input types for orgAdminService.
import { z } from 'zod'

import { closesOf } from '../utils/pipeline.js'
import {
  AVATAR_URL_MAX,
  currency,
  email,
  objectId,
  orgName,
  password,
  personName,
  TEMPLATE_BODY_MAX,
  title,
} from '../utils/validators.js'

export const orgProfileUpdate = z
  .object({ name: orgName.optional(), currency: currency.optional() })
  .refine((v) => v.name !== undefined || v.currency !== undefined, 'send name, currency or both')

// 'owner' is deliberately absent: ownership is transferred, never assigned.
const assignableRole = z.enum(['admin', 'manager', 'member'])

export const memberInvite = z.object({ email, role: assignableRole })

/** Who receives a removed member's records (a member of the org other than them; the person removing is the default). */
export const memberRemoveQuery = z.object({ reassignTo: objectId.optional() }).strict()

export const memberRoleUpdate = z.object({ role: assignableRole })

export const teamCreate = z.object({ name: title })

export const teamUpdate = z.object({
  name: title.optional(),
  memberIds: z.array(objectId).optional(),
})

const pipelineStage = z.object({
  key: z.string().trim().min(1).max(40),
  label: title,
  order: z.number(),
  // Which stages close a deal is config: exactly one closes as won, at least one as lost. null says "closes
  // nothing" on purpose; leaving it out is read as the won/lost keys' old meaning (closesOf).
  closes: z.enum(['won', 'lost']).nullable().optional(),
})

export const pipelineStagesUpdate = z.array(pipelineStage).superRefine((stages, ctx) => {
  const closing = stages.map(closesOf)
  const won = closing.filter((c) => c === 'won').length
  if (won !== 1) {
    ctx.addIssue({ code: 'custom', message: `closes: exactly one stage must close deals as won (got ${won})` })
  }
  if (!closing.includes('lost')) {
    ctx.addIssue({ code: 'custom', message: 'closes: at least one stage must close deals as lost' })
  }
})

export const emailTemplateCreate = z.object({
  name: title,
  subject: title,
  body: z.string().trim().min(1).max(TEMPLATE_BODY_MAX),
})

export const emailTemplateUpdate = emailTemplateCreate.partial()

export const profileUpdate = z.object({
  name: personName.optional(),
  avatarUrl: z.string().trim().max(AVATAR_URL_MAX).optional(),
})

export const passwordChange = z.object({ currentPassword: z.string().min(1), newPassword: password })

/** @typedef {z.infer<typeof assignableRole>} AssignableRole */
/** @typedef {z.infer<typeof orgProfileUpdate>} OrgProfileUpdateInput */
/** @typedef {z.infer<typeof memberInvite>} MemberInviteInput */
/** @typedef {z.infer<typeof teamUpdate>} TeamUpdateInput */
/** @typedef {z.infer<typeof pipelineStagesUpdate>} PipelineStagesInput */
/** @typedef {z.infer<typeof emailTemplateCreate>} EmailTemplateInput */
/** @typedef {z.infer<typeof emailTemplateUpdate>} EmailTemplateUpdateInput */
/** @typedef {z.infer<typeof profileUpdate>} ProfileUpdateInput */
/** @typedef {z.infer<typeof passwordChange>} PasswordChangeInput */
