// @ts-check
// AI endpoints. Express owns auth, tenancy and data; the FastAPI service only ever sees aiBriefService's bundle, sent
// by a worker process (src/worker.js) that runs the queued job.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idempotent } from '../middleware/idempotency.js'
import { chatBody, feedbackBody, jobIdParam, leadBriefBody, threadIdParam, threadListQuery } from '../schemas/ai.js'
import { idParam } from '../schemas/common.js'
import * as agent from '../services/agentService.js'
import { requestLeadBrief } from '../services/aiBriefService.js'
import { getJob, queueStats } from '../services/aiJobService.js'
import * as chat from '../services/chatService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

// 200 with the cached brief, or 202 { jobId }: poll GET /jobs/:jobId. With an Idempotency-Key, a retry gets the same jobId.
router.post(
  '/leads/:id/brief',
  requirePermission('ai', 'use'),
  validate({ params: idParam, body: leadBriefBody }),
  idempotent(),
  asyncHandler(async (req, res) => {
    const { status, data } = await requestLeadBrief(actorOf(req), param(req, 'id'), req.body ?? {}, req.log)
    apiResponse(res, data, null, status)
  }),
)

router.get(
  '/jobs/:jobId',
  requirePermission('ai', 'use'),
  validate({ params: jobIdParam }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await getJob(actorOf(req), param(req, 'jobId')))
  }),
)

// The org's queue, for its owner (org:manage is owner-only): S2.6 alerts build on these numbers.
router.get(
  '/queue/stats',
  requirePermission('org', 'manage'),
  asyncHandler(async (req, res) => {
    apiResponse(res, await queueStats(actorOf(req)))
  }),
)

// The chat streams server-sent events: the one route that does not answer with the JSON envelope once it has begun.
// Anything wrong before the first byte (permission, validation, limits, an unknown thread) is still an enveloped error;
// after it, a failure is an `error` frame. The AI being down is an `error` frame too, because the thread and the question are
// saved and the stream opens before the AI is asked: a 200 the 5xx SLO cannot see, so `ChatAnswersFailing` counts those. A client that leaves aborts the call to the AI service.
router.post(
  '/chat',
  requirePermission('ai', 'use'),
  validate({ body: chatBody }),
  asyncHandler(async (req, res) => {
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    const { frames } = await chat.startChat(actorOf(req), req.body, { signal: controller.signal, log: req.log })
    res.status(200).set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders()
    try {
      for await (const frame of frames) {
        if (res.destroyed) break
        res.write(`event: ${frame.event}\ndata: ${JSON.stringify(frame.data)}\n\n`)
      }
    } finally {
      // Closing the generator on a disconnect runs its `finally`: the partial answer is saved as aborted.
      await frames.return(undefined)
      res.end()
    }
  }),
)

router.get(
  '/chat/threads',
  requirePermission('ai', 'use'),
  validate({ query: threadListQuery }),
  asyncHandler(async (req, res) => {
    const { items, meta } = await chat.listThreads(actorOf(req), validatedQuery(req))
    apiResponse(res, items, meta)
  }),
)

router.get(
  '/chat/threads/:id',
  requirePermission('ai', 'use'),
  validate({ params: threadIdParam }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await chat.getThread(actorOf(req), param(req, 'id')))
  }),
)

router.post(
  '/chat/messages/:id/feedback',
  requirePermission('ai', 'use'),
  validate({ params: idParam, body: feedbackBody }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await chat.rateAnswer(actorOf(req), param(req, 'id'), req.body))
  }),
)

router.delete(
  '/chat/messages/:id/feedback',
  requirePermission('ai', 'use'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await chat.clearRating(actorOf(req), param(req, 'id'))
    apiResponse(res, { deleted: true })
  }),
)

router.delete(
  '/chat/threads/:id',
  requirePermission('ai', 'use'),
  validate({ params: threadIdParam }),
  asyncHandler(async (req, res) => {
    await chat.deleteThread(actorOf(req), param(req, 'id'))
    apiResponse(res, { deleted: true })
  }),
)

// A change the agent proposed in the chat. Only its proposer may answer it. The confirm runs the write through the normal
// services as the confirming user, and takes an Idempotency-Key like the other writes a client may retry.
router.post(
  '/agent/actions/:id/confirm',
  requirePermission('ai', 'use'),
  validate({ params: idParam }),
  idempotent(),
  asyncHandler(async (req, res) => {
    apiResponse(res, await agent.confirm(actorOf(req), param(req, 'id')))
  }),
)

router.post(
  '/agent/actions/:id/reject',
  requirePermission('ai', 'use'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await agent.reject(actorOf(req), param(req, 'id')))
  }),
)

export default router
