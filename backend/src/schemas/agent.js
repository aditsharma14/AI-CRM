// @ts-check
// The agent's tool arguments (what the AI service proposed, checked again here) and the action routes' params.
import { z } from 'zod'

const ref = z.number().int().min(1).max(10_000)
const recordType = z.enum(['lead', 'deal', 'contact', 'company'])

export const toolArgs = /** @type {const} */ ({
  search_records: z
    .object({ query: z.string().trim().min(1).max(200), types: z.array(recordType).max(4).optional() })
    .strict(),
  get_lead: z.object({ ref }).strict(),
  get_deal: z.object({ ref }).strict(),
  list_activities: z.object({ ref }).strict(),
  pipeline_summary: z.object({}).strict(),
  create_note: z.object({ ref, text: z.string().trim().min(1).max(2000) }).strict(),
  create_activity: z
    .object({
      ref,
      title: z.string().trim().min(1).max(200),
      type: z.enum(['task', 'call', 'meeting', 'event']).default('task'),
      dueDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
    })
    .strict(),
  move_deal_stage: z.object({ ref, stage: z.string().trim().min(1).max(60) }).strict(),
})

/** What the AI service's /v1/agent/step returns, re-validated before use. */
export const stepResponse = z
  .object({
    kind: z.enum(['tool_calls', 'answer']),
    calls: z
      .array(z.object({ id: z.string().max(40), name: z.string().max(40), args: z.record(z.string(), z.unknown()) }))
      .max(3),
    text: z.string().max(4000),
    dropped: z.number().int().min(0).default(0),
    usage: z.object({ inputTokens: z.number().int().min(0), outputTokens: z.number().int().min(0) }),
    model: z.string().max(100).optional(),
    promptVersion: z.string().max(40).optional(),
  })
  .strip()
