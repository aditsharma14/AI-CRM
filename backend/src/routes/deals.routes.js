// @ts-check
// Deal CRUD + move-stage (moving into won/lost closes the deal). Create and move-stage take an Idempotency-Key.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idempotent } from '../middleware/idempotency.js'
import { idParam } from '../schemas/common.js'
import { dealBoardQuery, dealCreate, dealListQuery, dealMoveStage, dealUpdate } from '../schemas/deals.js'
import * as dealsService from '../services/dealsService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

router.get(
  '/',
  requirePermission('crm', 'read'),
  validate({ query: dealListQuery }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await dealsService.list(actorOf(req), validatedQuery(req))
    apiResponse(res, items, meta)
  }),
)

// Before '/:id', or "board" would be read as an id.
router.get(
  '/board',
  requirePermission('crm', 'read'),
  validate({ query: dealBoardQuery }),
  asyncHandler(async (req, res) => apiResponse(res, await dealsService.board(actorOf(req), validatedQuery(req)))),
)

router.get(
  '/:id',
  requirePermission('crm', 'read'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => apiResponse(res, await dealsService.getById(actorOf(req), param(req, 'id')))),
)

router.post(
  '/',
  requirePermission('crm', 'write'),
  validate({ body: dealCreate }),
  idempotent(),
  asyncHandler(async (req, res) => {
    apiResponse(res, await dealsService.create(actorOf(req), req.body), null, 201)
  }),
)

router.patch(
  '/:id',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: dealUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await dealsService.update(actorOf(req), param(req, 'id'), req.body)),
  ),
)

router.delete(
  '/:id',
  requirePermission('crm', 'delete'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await dealsService.remove(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

router.patch(
  '/:id/move-stage',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: dealMoveStage }),
  idempotent(),
  asyncHandler(async (req, res) => {
    const { stageKey, wonLostReason, fields } = req.body
    apiResponse(res, await dealsService.moveStage(actorOf(req), param(req, 'id'), stageKey, wonLostReason, fields))
  }),
)

export default router
