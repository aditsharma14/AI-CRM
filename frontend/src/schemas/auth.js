// @ts-check
// Auth form schemas (sign in, register, accept an invite, forgot and reset password).
import { z } from 'zod'

import { email, passwordRule, personName, title } from './fragments.js'

// Sign in only checks that a password was typed: one set before the rule existed must still work (the backend does
// the same).
export const loginSchema = z.object({ email, password: z.string().min(1, 'Password is required') })

export const registerSchema = z.object({
  orgName: title('Organization name is required').min(2, 'Organization name is required'),
  name: personName('Your name is required'),
  email,
  password: passwordRule,
})

export const acceptInviteSchema = z.object({ name: personName('Your name is required'), password: passwordRule })

// The page the confirmation link opens asks for the password the registration was made with (ADR 0044); like sign-in,
// it only checks that one was typed.
export const verifyEmailSchema = z.object({ password: z.string().min(1, 'Password is required') })

export const forgotSchema = z.object({ email })

export const resetSchema = z
  .object({ password: passwordRule, confirmPassword: z.string() })
  .refine((v) => v.password === v.confirmPassword, { message: 'Passwords do not match', path: ['confirmPassword'] })
