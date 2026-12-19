// @ts-check
// CSV import (upload, preview, apply, status) and export. Import needs crm:write, export crm:read.
import express, { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idParam } from '../schemas/common.js'
import { exportParam, exportQuery, importApply, importPreview, importUploadQuery } from '../schemas/imports.js'
import * as importService from '../services/importService.js'
import { apiResponse, asyncHandler, badRequest } from '../utils/http.js'

export const importsRoutes = Router()
importsRoutes.use(auth)

// The upload is the raw file, not JSON. The parser's limit is a ceiling; importService.limits is the real rule.
const rawCsv = express.text({ type: ['text/csv', 'text/plain'], limit: '6mb', defaultCharset: 'utf-8' })

importsRoutes.post(
  '/',
  requirePermission('crm', 'write'),
  validate({ query: importUploadQuery }),
  rawCsv,
  asyncHandler(async (req, res) => {
    if (typeof req.body !== 'string') throw badRequest('Send the file as the request body with Content-Type: text/csv.')
    const charset = /charset=([^;\s]+)/i.exec(req.headers['content-type'] ?? '')?.[1]
    const { resource, filename } = /** @type {{ resource: 'lead' | 'contact' | 'company', filename?: string }} */ (
      validatedQuery(req)
    )
    apiResponse(
      res,
      await importService.createUpload(actorOf(req), { resource, filename, text: req.body, charset }),
      null,
      201,
    )
  }),
)

importsRoutes.get(
  '/:id',
  requirePermission('crm', 'write'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => apiResponse(res, await importService.getJob(actorOf(req), param(req, 'id')))),
)

importsRoutes.post(
  '/:id/preview',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: importPreview }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await importService.preview(actorOf(req), param(req, 'id'), req.body.mapping)),
  ),
)

importsRoutes.post(
  '/:id/apply',
  requirePermission('crm', 'write'),
  validate({ params: idParam, body: importApply }),
  asyncHandler(async (req, res) => {
    const result = await importService.apply(actorOf(req), param(req, 'id'), req.body.mapping, req.body.dryRun === true)
    if (result.queued) return apiResponse(res, result.job, null, 202)
    return apiResponse(res, { counts: result.counts, issues: result.issues })
  }),
)

export const exportsRoutes = Router()
exportsRoutes.use(auth)

exportsRoutes.get(
  '/:resource',
  requirePermission('crm', 'read'),
  validate({ params: exportParam, query: exportQuery }),
  asyncHandler(async (req, res) => {
    await importService.streamExport(
      actorOf(req),
      /** @type {'leads' | 'contacts' | 'companies'} */ (param(req, 'resource')),
      /** @type {import('../schemas/imports.js').ExportQuery} */ (validatedQuery(req)),
      res,
    )
  }),
)
