// @ts-check
// The event types a webhook can subscribe to: the outbox's "<entity>.<what happened>" names (outboxService.eventType).
export const EVENT_TYPES = /** @type {const} */ ([
  'lead.created',
  'lead.updated',
  'lead.deleted',
  'lead.converted',
  'contact.created',
  'contact.updated',
  'contact.deleted',
  'company.created',
  'company.updated',
  'company.deleted',
  'deal.created',
  'deal.updated',
  'deal.deleted',
  'deal.stage_changed',
  'deal.closed',
  'activity.created',
  'activity.updated',
  'activity.deleted',
  'activity.toggled',
  'note.created',
  'note.updated',
  'note.deleted',
  'pipeline.updated',
])

/** "*" subscribes to every type, including ones added later. */
export const ALL_EVENTS = '*'
