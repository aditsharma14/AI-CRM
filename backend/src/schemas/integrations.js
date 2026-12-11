// @ts-check
// Request schemas for /integrations: webhook endpoints, their secrets and delivery log.
import { z } from 'zod'

import { objectId } from '../utils/validators.js'
import { ALL_EVENTS, EVENT_TYPES } from '../utils/webhookEvents.js'

const url = z.string().trim().min(1).max(2048)
const events = z
  .array(z.enum([...EVENT_TYPES, ALL_EVENTS]))
  .min(1, 'choose at least one event')
  .max(EVENT_TYPES.length + 1)
const description = z.string().trim().max(200)

export const webhookCreate = z.object({ url, events, description: description.optional() }).strict()

export const webhookUpdate = z
  .object({
    url: url.optional(),
    events: events.optional(),
    description: description.optional(),
    active: z.boolean().optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, 'send at least one field to change')

/** How long the old secret keeps signing next to the new one. */
export const secretRotate = z.object({ overlapHours: z.number().int().min(0).max(168).default(24) }).strict()

export const webhookParam = z.object({ id: objectId })
export const deliveryParam = z.object({ id: objectId, deliveryId: objectId })

export const deliveryList = z
  .object({
    state: z.enum(['queued', 'running', 'done', 'dead']).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict()

/** @typedef {z.infer<typeof webhookCreate>} WebhookCreateInput */
/** @typedef {z.infer<typeof webhookUpdate>} WebhookUpdateInput */
/** @typedef {z.infer<typeof secretRotate>} SecretRotateInput */
/** @typedef {z.infer<typeof deliveryList>} DeliveryListInput */
