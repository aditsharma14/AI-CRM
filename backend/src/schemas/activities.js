// @ts-check
// Task/event request schemas — the validators and, via z.infer, the service input types.
import { z } from 'zod'

import {
  ifUpdatedAt,
  listQuery,
  objectId,
  optionalDate,
  optionalObjectId,
  optionalText,
  title,
} from '../utils/validators.js'

export const activityCreate = z.object({
  type: z.enum(['task', 'event', 'call', 'meeting']),
  title,
  description: optionalText,
  assigneeId: optionalObjectId,
  linkedTo: z.object({ entityType: z.enum(['lead', 'contact', 'company', 'deal']), entityId: objectId }).optional(),
  dueDate: optionalDate,
  priority: z.enum(['low', 'medium', 'high']).optional(),
  startAt: optionalDate,
  endAt: optionalDate,
  allDay: z.boolean().optional(),
  status: z.enum(['open', 'done']).optional(),
})

export const activityUpdate = activityCreate.partial().extend({ ifUpdatedAt })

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
