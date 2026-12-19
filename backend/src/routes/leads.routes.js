// @ts-check
// Lead CRUD + convert-to-deal. Create and convert take an Idempotency-Key.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idempotent } from '../middleware/idempotency.js'
import { idParam } from '../schemas/common.js'
import { leadConvert, leadCreate, leadListQuery, leadUpdate } from '../schemas/leads.js'
import * as leadsService from '../services/leadsService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

router.get(
  '/',
  requirePermission('crm', 'read'),
  validate({ query: leadListQuery }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await leadsService.crud.list(actorOf(req), validatedQuery(req))
    apiResponse(res, items, meta)
  }),
)

router.get(
  '/:id',
  requirePermission('crm', 'read'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => apiResponse(res, await leadsService.crud.getById(actorOf(req), param(req, 'id')))),
)

router.post(
  '/',
  requirePermission('crm', 'write'),
  validate({ body: leadCreate }),
  idempotent(),
  asyncHandler(async (req, res) => {
    apiResponse(res, await leadsService.crud.create(actorOf(req), req.body), null, 201)
  }),
)

router.patch(
  '/:id',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: leadUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await leadsService.crud.update(actorOf(req), param(req, 'id'), req.body)),
  ),
)

router.delete(
  '/:id',
  requirePermission('crm', 'delete'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await leadsService.remove(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

router.post(
  '/:id/convert',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: leadConvert }),
  idempotent(),
  asyncHandler(async (req, res) => {
    // With a key, the done record is saved inside convert's transaction: it can't be lost after the deal commits.
    const beforeCommit = req.idempotency?.saveInside(201)
    apiResponse(
      res,
      await leadsService.convertToDeal(actorOf(req), param(req, 'id'), req.body, { beforeCommit }),
      null,
      201,
    )
  }),
)

export default router
