// @ts-check
// Task/event request schemas — the validators and, via z.infer, the service input types.
import { z } from 'zod'

import {
  clearable,
  ifUpdatedAt,
  listQuery,
  objectId,
  optionalDate,
  optionalObjectId,
  optionalOf,
  optionalText,
  TEXT_MAX,
  title,
} from '../utils/validators.js'

const PRIORITY = z.enum(['low', 'medium', 'high'])
const LINK = z.object({ entityType: z.enum(['lead', 'contact', 'company', 'deal']), entityId: objectId })

const activityBase = z.object({
  type: z.enum(['task', 'event', 'call', 'meeting']),
  title,
  description: optionalText,
  assigneeId: optionalObjectId,
  linkedTo: optionalOf(LINK),
  dueDate: optionalDate,
  priority: optionalOf(PRIORITY),
  startAt: optionalDate,
  endAt: optionalDate,
  allDay: z.boolean().optional(),
  status: z.enum(['open', 'done']).optional(),
})

/**
 * An event cannot end before it starts. Both given: checked here. Only one given on an update: the service checks it against
 * the stored record (activitiesService.update).
 * @param {{ startAt?: Date | null, endAt?: Date | null }} v
 * @returns {boolean}
 */
export const endsAfterStart = (v) => !(v.startAt && v.endAt) || v.endAt >= v.startAt
const ENDS = { message: 'endAt must not be before startAt', path: ['endAt'] }

export const activityCreate = activityBase.refine(endsAfterStart, ENDS)

// In an update a blank or null clears the description, link, due date, priority, start and end; the type, title, assignee and status cannot be.
export const activityUpdate = activityBase
  .partial()
  .extend({
    ifUpdatedAt,
    description: clearable(z.string().trim().max(TEXT_MAX)),
    linkedTo: clearable(LINK),
    dueDate: clearable(z.coerce.date()),
    priority: clearable(PRIORITY),
    startAt: clearable(z.coerce.date()),
    endAt: clearable(z.coerce.date()),
  })
  .refine(endsAfterStart, ENDS)

// No sort or q: activitiesService.list always orders by the type's date field.
// entityType + entityId: the activities linked to one record (a lead page's timeline). Both or neither.
export const activityListQuery = listQuery({
  filters: {
    type: z.enum(['task', 'event', 'call', 'meeting']).optional(),
    status: z.enum(['open', 'done']).optional(),
    assigneeId: objectId.optional(),
    entityType: z.enum(['lead', 'contact', 'company', 'deal']).optional(),
    entityId: objectId.optional(),
  },
  dateRange: true,
}).refine((q) => (q.entityType === undefined) === (q.entityId === undefined), {
  message: 'entityType and entityId go together',
  path: ['entityId'],
})

/** @typedef {z.infer<typeof activityCreate>} ActivityCreateInput */
/** @typedef {z.infer<typeof activityUpdate>} ActivityUpdateInput */
/** @typedef {z.infer<typeof activityListQuery>} ActivityListQuery */
