// @ts-check
// Integrations: webhook endpoints, their secrets and delivery log. Everything needs integrations:manage (owner, admin).
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { blockWritesInDemo } from '../middleware/demo.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import {
  deliveryList,
  deliveryParam,
  secretRotate,
  webhookCreate,
  webhookParam,
  webhookUpdate,
} from '../schemas/integrations.js'
import * as webhookService from '../services/webhookService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
// Reading the endpoints and their deliveries stays on in the demo; every write is off (ADR 0032).
router.use(auth, blockWritesInDemo('Changing webhooks'), requirePermission('integrations', 'manage'))

router.get(
  '/webhooks',
  asyncHandler(async (req, res) => apiResponse(res, await webhookService.list(actorOf(req)))),
)
router.get(
  '/webhooks/events',
  asyncHandler(async (_req, res) => apiResponse(res, webhookService.eventTypes())),
)
router.post(
  '/webhooks',
  validate({ body: webhookCreate }),
  asyncHandler(async (req, res) => apiResponse(res, await webhookService.create(actorOf(req), req.body), null, 201)),
)
router.patch(
  '/webhooks/:id',
  validate({ params: webhookParam, body: webhookUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await webhookService.update(actorOf(req), param(req, 'id'), req.body)),
  ),
)
router.delete(
  '/webhooks/:id',
  validate({ params: webhookParam }),
  asyncHandler(async (req, res) => {
    await webhookService.remove(actorOf(req), param(req, 'id'))
    return apiResponse(res, { deleted: true })
  }),
)
router.post(
  '/webhooks/:id/rotate-secret',
  validate({ params: webhookParam, body: secretRotate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await webhookService.rotateSecret(actorOf(req), param(req, 'id'), req.body)),
  ),
)
router.get(
  '/webhooks/:id/deliveries',
  validate({ params: webhookParam, query: deliveryList }),
  asyncHandler(async (req, res) =>
    apiResponse(
      res,
      await webhookService.listDeliveries(actorOf(req), param(req, 'id'), /** @type {any} */ (validatedQuery(req))),
    ),
  ),
)
router.post(
  '/webhooks/:id/deliveries/purge-dead',
  validate({ params: webhookParam }),
  asyncHandler(async (req, res) => apiResponse(res, await webhookService.purgeDead(actorOf(req), param(req, 'id')))),
)
router.post(
  '/webhooks/:id/deliveries/:deliveryId/redeliver',
  validate({ params: deliveryParam }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await webhookService.redeliver(actorOf(req), param(req, 'id'), param(req, 'deliveryId'))),
  ),
)

export default router
