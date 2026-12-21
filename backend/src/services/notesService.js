// @ts-check
// Note CRUD (the factory), shared by the routes and the chat agent's confirmed writes.
import Note from '../models/Note.js'
import { entityModel } from '../policies/references.js'
import { noteList } from '../schemas/crm.js'
import { createCrudService } from './crudService.js'

export const crud = createCrudService(Note, {
  // authorId is the note's owner field: set to the writer on create, never reassignable.
  resource: 'note',
  list: noteList,
  populate: { path: 'authorId', select: 'name avatarUrl' },
  activityLabel: 'Note',
  indexAs: 'note',
  // "Created note "Called, will ring back" on a lead": the first 40 characters, and what it is attached to.
  describe: (doc) => `note "${doc.body.length > 40 ? `${doc.body.slice(0, 40)}…` : doc.body}" on a ${doc.entityType}`,
  // What a note is attached to is fixed after create, so only a create body carries entityId.
  references: (body) =>
    body.entityId === undefined
      ? []
      : [{ field: 'entityId', model: entityModel('entityType', body.entityType), ids: body.entityId, lock: true }],
})
