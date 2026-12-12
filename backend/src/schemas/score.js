// @ts-check
// What the AI service answers to POST /v1/score. Express re-validates it before storing anything.
import { z } from 'zod'

export const scoreResponse = z.object({
  probability: z.number().min(0).max(1),
  reasons: z
    .array(
      z.object({
        feature: z.string().min(1).max(60),
        label: z.string().min(1).max(120),
        direction: z.enum(['up', 'down']),
      }),
    )
    .max(5),
  model: z.string().min(1).max(60),
  sha256: z.string().length(64),
})

/** @typedef {z.infer<typeof scoreResponse>} ScoreResponse */
