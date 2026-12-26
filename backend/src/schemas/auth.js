// @ts-check
// Auth request schemas — validators plus z.infer input types for authService.
import { z } from 'zod'

import { email, orgName, password, personName } from '../utils/validators.js'

export const registerOrg = z.object({
  orgName,
  name: personName,
  email,
  password,
})

// Login doesn't re-apply the password-strength rule: an old, weaker password
// must still be able to sign in.
export const login = z.object({ email, password: z.string().min(1) })

export const acceptInvite = z.object({ token: z.string().min(1), name: personName, password })

export const forgotPassword = z.object({ email })

// The password the registration was made with: the link alone does not confirm an address (ADR 0044). Any non-empty text
// here, like login: the check is against the stored hash, not the password rule.
export const verifyEmail = z.object({ token: z.string().min(1), password: z.string().min(1) })

export const resendVerification = z.object({ email })

export const resetPassword = z.object({ token: z.string().min(1), password })

/** @typedef {z.infer<typeof registerOrg>} RegisterOrgInput */
/** @typedef {z.infer<typeof login>} LoginInput */
/** @typedef {z.infer<typeof acceptInvite>} AcceptInviteInput */
/** @typedef {z.infer<typeof verifyEmail>} VerifyEmailInput */
/** @typedef {z.infer<typeof resetPassword>} ResetPasswordInput */
