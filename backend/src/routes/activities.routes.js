// @ts-check
// Task + calendar-event CRUD over the shared Activity model.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { activityCreate, activityListQuery, activityUpdate } from '../schemas/activities.js'
import { idParam } from '../schemas/common.js'
import * as activitiesService from '../services/activitiesService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

router.get(
  '/',
  requirePermission('crm', 'read'),
  validate({ query: activityListQuery }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await activitiesService.list(actorOf(req), validatedQuery(req))
    apiResponse(res, items, meta)
  }),
)

router.get(
  '/:id',
  requirePermission('crm', 'read'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await activitiesService.crud.getById(actorOf(req), param(req, 'id'))),
  ),
)

router.post(
  '/',
  requirePermission('crm', 'write'),
  validate({ body: activityCreate }),
  asyncHandler(async (req, res) => apiResponse(res, await activitiesService.create(actorOf(req), req.body), null, 201)),
)

router.patch(
  '/:id',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: activityUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await activitiesService.crud.update(actorOf(req), param(req, 'id'), req.body)),
  ),
)

// The single most common task action — a one-click done/open toggle,
// separate from the full edit form.
router.patch(
  '/:id/toggle-status',
  requirePermission('crm', 'write'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await activitiesService.toggleStatus(actorOf(req), param(req, 'id'))),
  ),
)

router.delete(
  '/:id',
  requirePermission('crm', 'delete'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await activitiesService.crud.remove(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

export default router
