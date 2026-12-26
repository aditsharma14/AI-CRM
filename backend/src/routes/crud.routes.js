// @ts-check
// The generic CRUD factory for Contacts, Companies and Notes: one router each, mounted by app.js.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idParam } from '../schemas/common.js'
import {
  companyCreate,
  companyListQuery,
  companyUpdate,
  contactCreate,
  contactListQuery,
  contactUpdate,
  noteCreate,
  noteListQuery,
  noteUpdate,
} from '../schemas/crm.js'
import { crud as companiesCrud } from '../services/companiesService.js'
import { crud as contactsCrud } from '../services/contactsService.js'
import { crud as notesCrud } from '../services/notesService.js'
import { linkCounts } from '../services/referenceCleanupService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

/** The five REST endpoints for one resource, behind auth, for app.js to mount at the resource's path. */
/**
 * @param {ReturnType<typeof import("../services/crudService.js").createCrudService>} service
 * @param {{ createSchema: import('zod').ZodType, updateSchema: import('zod').ZodType, listSchema: import('zod').ZodType, linkType?: 'company' | 'contact' }} schemas
 * @returns {import('express').Router}
 */
function crudRouter(service, { createSchema, updateSchema, listSchema, linkType }) {
  const router = Router()
  router.use(auth)

  router.get(
    '/',
    requirePermission('crm', 'read'),
    validate({ query: listSchema }),
    asyncHandler(async (req, res) => {
      const { items, meta } = await service.list(actorOf(req), validatedQuery(req))
      apiResponse(res, items, meta)
    }),
  )

  // How many records a delete will unlink (the delete dialog says so). Before `/:id` so it is not read as an id.
  if (linkType)
    router.get(
      '/:id/links',
      requirePermission('crm', 'delete'),
      validate({ params: idParam }),
      asyncHandler(async (req, res) =>
        apiResponse(res, await linkCounts(actorOf(req).orgId, linkType, param(req, 'id'))),
      ),
    )

  router.get(
    '/:id',
    requirePermission('crm', 'read'),
    validate({ params: idParam }),
    asyncHandler(async (req, res) => apiResponse(res, await service.getById(actorOf(req), param(req, 'id')))),
  )

  router.post(
    '/',
    requirePermission('crm', 'write'),
    validate({ body: createSchema }),
    asyncHandler(async (req, res) => {
      apiResponse(res, await service.create(actorOf(req), req.body), null, 201)
    }),
  )

  router.patch(
    '/:id',
    requirePermission('crm', 'write'),
    validate({ params: idParam, body: updateSchema }),
    asyncHandler(async (req, res) => apiResponse(res, await service.update(actorOf(req), param(req, 'id'), req.body))),
  )

  router.delete(
    '/:id',
    requirePermission('crm', 'delete'),
    validate({ params: idParam }),
    asyncHandler(async (req, res) => {
      await service.remove(actorOf(req), param(req, 'id'))
      apiResponse(res, null)
    }),
  )

  return router
}

export const contactsRoutes = crudRouter(contactsCrud, {
  createSchema: contactCreate,
  updateSchema: contactUpdate,
  listSchema: contactListQuery,
  linkType: 'contact',
})

export const companiesRoutes = crudRouter(companiesCrud, {
  createSchema: companyCreate,
  updateSchema: companyUpdate,
  listSchema: companyListQuery,
  linkType: 'company',
})

export const notesRoutes = crudRouter(notesCrud, {
  createSchema: noteCreate,
  updateSchema: noteUpdate,
  listSchema: noteListQuery,
})
