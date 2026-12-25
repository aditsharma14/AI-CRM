// @ts-check
// Org profile, teams, members/roles, invites, pipeline & template config.
import { Router } from 'express'

import { actorOf, auth } from '../middleware/auth.js'
import { blockInDemo } from '../middleware/demo.js'
import { param, requirePermission, validate, validatedQuery } from '../middleware/guards.js'
import { idParam } from '../schemas/common.js'
import {
  emailTemplateCreate,
  emailTemplateUpdate,
  memberInvite,
  memberRemoveQuery,
  memberRoleUpdate,
  orgProfileUpdate,
  passwordChange,
  pipelineStagesUpdate,
  profileUpdate,
  teamCreate,
  teamUpdate,
} from '../schemas/org.js'
import * as inviteAdminService from '../services/inviteAdminService.js'
import * as orgAdminService from '../services/orgAdminService.js'
import { countOwned } from '../services/ownedRecordsService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

// ---- Org profile ----

router.get(
  '/',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.getOrg(actorOf(req).orgId))),
)

router.patch(
  '/',
  blockInDemo('Changing the workspace profile'),
  requirePermission('org', 'manage'),
  validate({ body: orgProfileUpdate }),
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.updateOrgProfile(actorOf(req), req.body))),
)

// ---- Members ----

router.get(
  '/members',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listMembers(actorOf(req).orgId))),
)

router.post(
  '/members/invite',
  blockInDemo('Inviting people'),
  requirePermission('members', 'manage'),
  validate({ body: memberInvite }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await orgAdminService.inviteMember(actorOf(req), req.body), null, 201)
  }),
)

router.get(
  '/invites',
  requirePermission('members', 'manage'),
  asyncHandler(async (req, res) => apiResponse(res, await inviteAdminService.listInvites(actorOf(req).orgId))),
)

router.delete(
  '/invites/:id',
  blockInDemo('Revoking invites'),
  requirePermission('members', 'manage'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await inviteAdminService.revokeInvite(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

router.patch(
  '/members/:id/role',
  blockInDemo('Changing a role'),
  requirePermission('members', 'manage'),
  validate({ params: idParam, body: memberRoleUpdate }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await orgAdminService.updateMemberRole(actorOf(req), param(req, 'id'), req.body.role))
  }),
)

router.get(
  '/members/:id/records',
  requirePermission('members', 'manage'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => apiResponse(res, await countOwned(actorOf(req).orgId, param(req, 'id')))),
)

router.delete(
  '/members/:id',
  blockInDemo('Removing a member'),
  requirePermission('members', 'manage'),
  validate({ params: idParam, query: memberRemoveQuery }),
  asyncHandler(async (req, res) => {
    await orgAdminService.removeMember(actorOf(req), param(req, 'id'), validatedQuery(req))
    apiResponse(res, null)
  }),
)

// ---- Teams ----

router.get(
  '/teams',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listTeams(actorOf(req).orgId))),
)

router.post(
  '/teams',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ body: teamCreate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.createTeam(actorOf(req), req.body.name), null, 201),
  ),
)

router.patch(
  '/teams/:id',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ params: idParam, body: teamUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updateTeam(actorOf(req), param(req, 'id'), req.body)),
  ),
)

router.delete(
  '/teams/:id',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await orgAdminService.deleteTeam(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

// ---- Pipeline stages ----

router.get(
  '/pipeline-stages',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.getPipelineStages(actorOf(req).orgId))),
)

router.patch(
  '/pipeline-stages',
  blockInDemo('Changing the pipeline'),
  requirePermission('pipeline', 'configure'),
  validate({ body: pipelineStagesUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updatePipelineStages(actorOf(req), req.body)),
  ),
)

// ---- Email templates ----

router.get(
  '/email-templates',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listEmailTemplates(actorOf(req).orgId))),
)

router.post(
  '/email-templates',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ body: emailTemplateCreate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.createEmailTemplate(actorOf(req), req.body), null, 201),
  ),
)

router.patch(
  '/email-templates/:id',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ params: idParam, body: emailTemplateUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updateEmailTemplate(actorOf(req), param(req, 'id'), req.body)),
  ),
)

router.delete(
  '/email-templates/:id',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await orgAdminService.deleteEmailTemplate(actorOf(req), param(req, 'id'))
    apiResponse(res, null)
  }),
)

// ---- "Me" ----

router.patch(
  '/me',
  blockInDemo('Changing the profile'),
  validate({ body: profileUpdate }),
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.updateProfile(actorOf(req).id, req.body))),
)

router.patch(
  '/me/password',
  blockInDemo('Changing a password'),
  validate({ body: passwordChange }),
  asyncHandler(async (req, res) => {
    await orgAdminService.changePassword(actorOf(req).id, req.body)
    apiResponse(res, null)
  }),
)

export default router
