// @ts-check
// The task and calendar-event form schemas (both are activities in the API).
import { z } from 'zod'

import { optionalDate, optionalParagraph, requiredDate, title } from './fragments.js'

export const taskSchema = z.object({
  title: title('Title is required'),
  description: optionalParagraph,
  dueDate: optionalDate,
  priority: z.enum(['low', 'medium', 'high']).optional(),
})

// The API leaves startAt optional for every activity type; an event on a calendar needs one.
export const eventSchema = z.object({
  title: title('Title is required'),
  description: optionalParagraph,
  startAt: requiredDate('Start time is required'),
  endAt: optionalDate,
})
