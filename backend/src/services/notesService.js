// @ts-check
// Note CRUD (the factory), shared by the routes and the chat agent's confirmed writes.
import Note from '../models/Note.js'
import { entityModel } from '../policies/references.js'
import { noteList } from '../schemas/crm.js'
import { createCrudService } from './crudService.js'

const base = createCrudService(Note, {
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

/**
 * A note whose author was removed no longer populates: the name stored at removal stands in, marked as removed, in the
 * shape a live author has (as the audit trail does, D10).
 * @param {unknown} note A lean note or a document.
 * @returns {Record<string, unknown>}
 */
function withAuthor(note) {
  const doc = /** @type {{ toObject?: () => Record<string, unknown> } & Record<string, unknown>} */ (note)
  const { authorName, ...rest } = typeof doc.toObject === 'function' ? doc.toObject() : doc
  return rest.authorId || !authorName ? rest : { ...rest, authorId: { name: authorName, removed: true } }
}

export const crud = {
  ...base,
  /** @type {typeof base.list} */
  async list(actor, query) {
    const page = await base.list(actor, query)
    return { ...page, items: /** @type {*} */ (page.items.map(withAuthor)) }
  },
  /** @type {typeof base.getById} */
  async getById(actor, id) {
    return /** @type {Awaited<ReturnType<typeof base.getById>>} */ (
      /** @type {unknown} */ (withAuthor(await base.getById(actor, id)))
    )
  },
}
