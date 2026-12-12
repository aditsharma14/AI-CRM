// The generic CRUD factory for Contacts, Companies and Notes: one router each, mounted by app.js.
import { Router } from 'express'

import { auth } from '../middleware/auth.js'
import { requirePermission, validate } from '../middleware/guards.js'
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
import { apiResponse, asyncHandler } from '../utils/http.js'

/** The five REST endpoints for one resource, behind auth, for app.js to mount at the resource's path. */
function crudRouter(service, { createSchema, updateSchema, listSchema }) {
  const router = Router()
  router.use(auth)

  router.get(
    '/',
    requirePermission('crm', 'read'),
    validate({ query: listSchema }),
    asyncHandler(async (req, res) => {
      const { items, meta } = await service.list(req.user, req.query)
      apiResponse(res, items, meta)
    }),
  )

  router.get(
    '/:id',
    requirePermission('crm', 'read'),
    validate({ params: idParam }),
    asyncHandler(async (req, res) => apiResponse(res, await service.getById(req.user, req.params.id))),
  )

  router.post(
    '/',
    requirePermission('crm', 'write'),
    validate({ body: createSchema }),
    asyncHandler(async (req, res) => {
      apiResponse(res, await service.create(req.user, req.body), null, 201)
    }),
  )

  router.patch(
    '/:id',
    requirePermission('crm', 'write'),
    validate({ params: idParam, body: updateSchema }),
    asyncHandler(async (req, res) => apiResponse(res, await service.update(req.user, req.params.id, req.body))),
  )

  router.delete(
    '/:id',
    requirePermission('crm', 'delete'),
    validate({ params: idParam }),
    asyncHandler(async (req, res) => {
      await service.remove(req.user, req.params.id)
      apiResponse(res, null)
    }),
  )

  return router
}

export const contactsRoutes = crudRouter(contactsCrud, {
  createSchema: contactCreate,
  updateSchema: contactUpdate,
  listSchema: contactListQuery,
})

export const companiesRoutes = crudRouter(companiesCrud, {
  createSchema: companyCreate,
  updateSchema: companyUpdate,
  listSchema: companyListQuery,
})

export const notesRoutes = crudRouter(notesCrud, {
  createSchema: noteCreate,
  updateSchema: noteUpdate,
  listSchema: noteListQuery,
})
