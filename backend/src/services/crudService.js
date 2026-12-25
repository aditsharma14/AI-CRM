// @ts-check
// Generic factory: list/getById/create/update/remove for any model. Every write commits with its audit entry.
import User from '../models/User.js'
import { canReassign, missOrForbidden, ownerField, sanitizeWrite, scopeFor } from '../policies/ownership.js'
import { assertReferencesInOrg, scopedPopulate } from '../policies/references.js'
import { badRequest, notFound, staleSave, unauthorized } from '../utils/http.js'
import { buildListQuery, cursorPaginate, paginate } from '../utils/queryBuilder.js'
import { labelFor, logActivity } from './activityLogService.js'
import { removeDependents } from './dependentsService.js'
import { enqueueIndex } from './ragIndexService.js'

/** @typedef {import('../types/index.js').AuthUser} AuthUser */
/** @typedef {import('../types/index.js').ListQuery} ListQuery */
/** @typedef {import('../types/index.js').PageMeta} PageMeta */
/** @typedef {import('../types/index.js').CursorMeta} CursorMeta */
/** @typedef {import('../policies/ownership.js').OwnedResource} OwnedResource */

/**
 * @typedef {object} CrudOptions
 * @property {OwnedResource} resource Selects the ownership policy in policies/ownership.js.
 * @property {import('../utils/validators.js').ListSpec} [list] The list endpoint's spec (from src/schemas). The route
 *   validates against it, and the filterable and sortable fields come from the same object. Omit it only when the
 *   resource has its own list function (activities); `list()` then filters by nothing.
 * @property {string[]} [searchFields] Text-index fields `?q=` searches, when the spec allows search.
 * @property {string} [dateField]
 * @property {import('mongoose').PopulateOptions | import('mongoose').PopulateOptions[]} [populate]
 * @property {string} [activityLabel] e.g. "Lead" — enables audit-trail logging of create/update/delete.
 * @property {(doc: import('mongoose').HydratedDocument<any>) => string} [describe] What the audit message calls a record
 *   (default: the lowercase label and the record's name, `lead "Acme"`); an activity says `task "Call back"`.
 * @property {import('../models/RagIndexJob.js').RagType} [indexAs] Makes every write queue a search-index update for the
 *   record, in the write's transaction (ragIndexService). Omit it for what the chat does not search.
 * @property {import('./dependentsService.js').ParentType} [parentOf] A delete also removes the notes and activities that
 *   point at the record (dependentsService), in the same transaction.
 * @property {(body: Record<string, unknown>) => import('../policies/references.js').Reference[]} [references]
 *   The ids a write body points at; create and update reject any outside the caller's org.
 * @property {(orgId: unknown, before: any, after: any, session: import('mongoose').ClientSession) => Promise<void>} [onChange]
 *   Called inside the write's transaction with the record before and after it (null before a create, null after a
 *   delete), so a derived total commits or rolls back with the write. Like `work`, it may run again after a conflict.
 */

/**
 * Backs any org-scoped, owned resource with the same five operations.
 * Framework-free — takes `actor` ({ id, orgId, role }, i.e. req.user) and
 * plain objects, so it's callable and testable without Express.
 * @template T Raw document shape of the model (e.g. LeadRecord).
 * @param {import('mongoose').Model<T>} Model
 * @param {CrudOptions} options
 * @returns The five operations, typed to the model's documents.
 */
export function createCrudService(Model, options) {
  const {
    resource,
    list = { filters: {} },
    searchFields,
    dateField,
    populate,
    activityLabel,
    describe,
    references,
    onChange,
    indexAs,
    parentOf,
  } = options
  const filterableFields = Object.keys(list.filters)
  const sortableFields = list.sort ?? []
  const field = ownerField(resource) // throws at boot for a resource with no policy

  /**
   * @param {AuthUser} actor
   * @param {'create' | 'update' | 'delete'} action
   * @param {import('mongoose').HydratedDocument<T>} doc
   * @param {import('./activityLogService.js').WriteOptions} [options]
   * @returns {Promise<void> | undefined}
   */
  const log = (actor, action, doc, { session } = {}) => {
    if (!activityLabel) return
    return logActivity(
      {
        orgId: actor.orgId,
        userId: actor.id,
        action,
        entityType: /** @type {import('./activityLogService.js').LoggedEntity} */ (activityLabel.toLowerCase()),
        // Boundary cast: with T generic, Mongoose can't resolve _id's type, but
        // every model in this app uses the default ObjectId _id.
        entityId: /** @type {import('mongoose').Types.ObjectId} */ (doc._id),
        // Boundary cast: with T generic tsc can't see the version field every CRM model has.
        record: /** @type {{ version?: number | null }} */ (/** @type {unknown} */ (doc)),
        message: `${action === 'create' ? 'Created' : action === 'update' ? 'Updated' : 'Deleted'} ${
          describe ? describe(doc) : `${activityLabel.toLowerCase()} "${labelFor(doc)}"`
        }`,
      },
      { session },
    )
  }

  // Reassignment may only point at someone in the caller's own org — an id
  // from another tenant would otherwise populate that tenant's user here.
  /**
   * @param {AuthUser} actor
   * @param {Record<string, unknown>} body
   * @param {import('mongoose').ClientSession} session
   * @returns {Promise<void>}
   * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER
   */
  const assertOwnerInOrg = async (actor, body, session) => {
    if (body[field] === undefined) return
    const self = String(body[field]) === String(actor.id)
    if (!self && !canReassign(actor, resource)) return
    // A write, not a read: removing that member in another transaction then conflicts with this one, so a record is never
    // left owned by someone just removed (D11, ADR 0040; the same lock as actorStanding). It is also the writer's own row
    // when they are the owner, so a member saving while they are removed is refused, not kept.
    const touched = await User.updateOne(
      { _id: String(body[field]), orgId: actor.orgId },
      { $set: { updatedAt: new Date() } },
      { session },
    )
    if (touched.matchedCount !== 1) {
      if (self) throw unauthorized('Invalid or expired access token.')
      throw badRequest(`${field} must be a member of your organization.`, 'INVALID_OWNER')
    }
  }

  /**
   * Runs `work` in the caller's transaction, or in one of its own. The write and its audit entry are in `work`, so
   * they commit or roll back together. Mongoose reruns `work` after a transient error (a write conflict), so it must
   * only touch the database through `session`: no logging and no in-memory state that a rerun would repeat.
   * @template R
   * @param {import('mongoose').ClientSession | undefined} session
   * @param {(session: import('mongoose').ClientSession) => Promise<R>} work
   * @returns {Promise<R>}
   */
  const transact = (session, work) => (session ? work(session) : Model.db.transaction(work))

  return {
    /**
     * @param {AuthUser} actor
     * @param {ListQuery & Record<string, unknown>} query
     * @returns {Promise<{ items: import('../utils/queryBuilder.js').LeanRows<T>, meta: PageMeta | CursorMeta }>}
     */
    async list(actor, query) {
      const plan = buildListQuery(query, { filterableFields, searchFields, sortableFields, dateField })
      Object.assign(plan.filter, { orgId: actor.orgId }, scopeFor(actor, resource, 'read'))
      const scoped = populate && scopedPopulate(populate, actor.orgId)
      if (list.cursor) return cursorPaginate(Model, plan, { resource, query }, scoped)
      return paginate(Model, plan, scoped)
    },

    /**
     * @param {AuthUser} actor
     * @param {string} id
     * @returns {Promise<import('mongoose').HydratedDocument<T>>}
     * @throws {import('../utils/http.js').AppError} 404
     */
    async getById(actor, id) {
      const query = Model.findOne({ _id: id, orgId: actor.orgId, ...scopeFor(actor, resource, 'read') })
      const doc = await (populate ? query.populate(scopedPopulate(populate, actor.orgId)) : query)
      if (!doc) throw notFound(`${Model.modelName} not found.`)
      return doc
    },

    /**
     * @param {AuthUser} actor
     * @param {Record<string, unknown>} body A validated create body (see src/schemas).
     * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to create inside a transaction.
     * @returns {Promise<import('mongoose').HydratedDocument<T>>}
     * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER, 400 VALIDATION_ERROR (a reference outside the org)
     */
    async create(actor, body, { session } = {}) {
      return transact(session, async (tx) => {
        const clean = sanitizeWrite(actor, resource, body, { isCreate: true })
        await assertOwnerInOrg(actor, clean, tx)
        if (references) await assertReferencesInOrg(actor.orgId, references(clean), { session: tx })
        // orgId last, so nothing in the body can ever override it.
        // Boundary cast: `clean` was validated by the resource's Zod schema and
        // sanitised by the policy, but tsc can't relate that to the generic T.
        const created =
          /** @type {import('mongoose').DeepPartial<import('mongoose').ApplyBasicCreateCasting<import('mongoose').Require_id<T>>>} */ (
            /** @type {unknown} */ ({ ...clean, orgId: actor.orgId })
          )
        // Array form: it's the only way Model.create takes a session.
        const [first] = await Model.create([created], { session: tx })
        // Boundary cast: create([one doc]) resolves to exactly one document, but tsc only
        // sees the array overload's loosely typed, possibly-undefined element.
        const doc = /** @type {import('mongoose').HydratedDocument<T>} */ (first)
        await onChange?.(actor.orgId, null, doc, tx)
        if (indexAs)
          await enqueueIndex(
            actor.orgId,
            indexAs,
            /** @type {import('mongoose').Types.ObjectId} */ (doc._id),
            'index',
            { session: tx },
          )
        await log(actor, 'create', doc, { session: tx })
        return doc
      })
    },

    /**
     * @param {AuthUser} actor
     * @param {string} id
     * @param {Record<string, unknown>} body A validated update body (see src/schemas).
     * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to update inside a transaction.
     * @returns {Promise<import('mongoose').HydratedDocument<T>>}
     * @throws {import('../utils/http.js').AppError} 400 INVALID_OWNER, 400 VALIDATION_ERROR (a reference outside the org), 403, 404
     */
    async update(actor, id, body, { session } = {}) {
      return transact(session, async (tx) => {
        const { ifUpdatedAt, ...fields } = body
        const clean = sanitizeWrite(actor, resource, fields)
        await assertOwnerInOrg(actor, clean, tx)
        if (references) await assertReferencesInOrg(actor.orgId, references(clean), { session: tx })
        // One atomic, scoped write: a record the caller can't change is simply
        // not matched, so there's no check-then-write race. With `ifUpdatedAt` it is matched only while nobody has
        // saved it since the editor read it, so a stale save changes nothing.
        const scoped = { _id: id, orgId: actor.orgId, ...scopeFor(actor, resource, 'write') }
        const filter = ifUpdatedAt ? { ...scoped, updatedAt: new Date(String(ifUpdatedAt)) } : scoped
        // The record as it was, read in the same transaction: a write that lands in between is a write conflict.
        const before = onChange ? await Model.findOne(filter).session(tx).lean() : null
        // A null is "clear this field" (the update schemas let it through only for the optional ones). A field that has a
        // default goes back to it (a deal's probability is 50 again, tags are []); any other is unset, not stored as null.
        // One meaning for every read: hydrated, lean and listed documents agree (ADR 0043).
        /** @type {Record<string, unknown>} */
        const unset = {}
        /** @type {Record<string, unknown>} */
        const set = {}
        for (const [key, value] of Object.entries(clean)) {
          if (value !== null) set[key] = value
          else {
            const fallback = /** @type {{ getDefault?: () => unknown } | undefined} */ (
              Model.schema.path(key)
            )?.getDefault?.()
            if (fallback === undefined) unset[key] = ''
            else set[key] = fallback
          }
        }
        const doc = await Model.findOneAndUpdate(
          filter,
          /** @type {import('mongoose').UpdateQuery<T>} */ (
            /** @type {unknown} */ ({
              ...set,
              ...(Object.keys(unset).length ? { $unset: unset } : {}),
              $inc: { version: 1 },
            })
          ),
          {
            returnDocument: 'after',
            runValidators: true,
            session: tx,
          },
        )
        if (!doc) {
          // Still ours but not as the editor saw it: someone saved first. Gone or not ours: the usual 404 / 403.
          if (ifUpdatedAt && (await Model.exists(scoped).session(tx))) throw staleSave()
          throw await missOrForbidden(Model, actor, id)
        }
        await onChange?.(actor.orgId, before, doc, tx)
        if (indexAs)
          await enqueueIndex(
            actor.orgId,
            indexAs,
            /** @type {import('mongoose').Types.ObjectId} */ (doc._id),
            'index',
            { session: tx },
          )
        await log(actor, 'update', doc, { session: tx })
        return doc
      })
    },

    /**
     * @param {AuthUser} actor
     * @param {string} id
     * @param {import('./activityLogService.js').WriteOptions} [options] Pass a session to delete inside a transaction.
     * @returns {Promise<import('mongoose').HydratedDocument<T>>}
     * @throws {import('../utils/http.js').AppError} 403, 404
     */
    async remove(actor, id, { session } = {}) {
      return transact(session, async (tx) => {
        const doc = await Model.findOneAndDelete(
          { _id: id, orgId: actor.orgId, ...scopeFor(actor, resource, 'delete') },
          { session: tx },
        )
        if (!doc) throw await missOrForbidden(Model, actor, id)
        await onChange?.(actor.orgId, doc, null, tx)
        if (parentOf) await removeDependents(actor.orgId, parentOf, doc._id, tx)
        if (indexAs)
          await enqueueIndex(
            actor.orgId,
            indexAs,
            /** @type {import('mongoose').Types.ObjectId} */ (doc._id),
            'delete',
            { session: tx },
          )
        await log(actor, 'delete', doc, { session: tx })
        return doc
      })
    },
  }
}
