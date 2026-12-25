// @ts-check
// The task and calendar-event form schemas (both are activities in the API).
import { z } from 'zod'

import { optionalDate, optionalEnum, optionalObjectId, optionalParagraph, requiredDate, title } from './fragments.js'

export const taskSchema = z.object({
  title: title('Title is required'),
  description: optionalParagraph,
  dueDate: optionalDate,
  priority: optionalEnum(['low', 'medium', 'high']),
  assigneeId: optionalObjectId,
})

// The API leaves startAt optional for every activity type; an event on a calendar needs one.
export const eventSchema = z
  .object({
    title: title('Title is required'),
    description: optionalParagraph,
    startAt: requiredDate('Start time is required'),
    endAt: optionalDate,
    assigneeId: optionalObjectId,
  })
  // The same rule as the API (D19): an event may not end before it starts; ending at the same moment is allowed.
  .refine((v) => !v.endAt || Date.parse(v.endAt) >= Date.parse(v.startAt), {
    message: 'The end must not be before the start',
    path: ['endAt'],
  })
