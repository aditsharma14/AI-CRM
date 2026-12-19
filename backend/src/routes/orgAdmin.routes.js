// Org profile, teams, members/roles, invites, pipeline & template config.
import { Router } from 'express'

import { auth } from '../middleware/auth.js'
import { blockInDemo } from '../middleware/demo.js'
import { requirePermission, validate } from '../middleware/guards.js'
import { idParam } from '../schemas/common.js'
import {
  emailTemplateCreate,
  emailTemplateUpdate,
  memberInvite,
  memberRoleUpdate,
  orgProfileUpdate,
  passwordChange,
  pipelineStagesUpdate,
  profileUpdate,
  teamCreate,
  teamUpdate,
} from '../schemas/org.js'
import * as orgAdminService from '../services/orgAdminService.js'
import { apiResponse, asyncHandler } from '../utils/http.js'

const router = Router()
router.use(auth)

// ---- Org profile ----

router.get(
  '/',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.getOrg(req.user.orgId))),
)

router.patch(
  '/',
  blockInDemo('Changing the workspace profile'),
  requirePermission('org', 'manage'),
  validate({ body: orgProfileUpdate }),
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.updateOrgProfile(req.user.orgId, req.body))),
)

// ---- Members ----

router.get(
  '/members',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listMembers(req.user.orgId))),
)

router.post(
  '/members/invite',
  blockInDemo('Inviting people'),
  requirePermission('members', 'manage'),
  validate({ body: memberInvite }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await orgAdminService.inviteMember(req.user, req.body), null, 201)
  }),
)

router.patch(
  '/members/:id/role',
  blockInDemo('Changing a role'),
  requirePermission('members', 'manage'),
  validate({ params: idParam, body: memberRoleUpdate }),
  asyncHandler(async (req, res) => {
    apiResponse(res, await orgAdminService.updateMemberRole(req.user, req.params.id, req.body.role))
  }),
)

router.delete(
  '/members/:id',
  blockInDemo('Removing a member'),
  requirePermission('members', 'manage'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await orgAdminService.removeMember(req.user, req.params.id)
    apiResponse(res, null)
  }),
)

// ---- Teams ----

router.get(
  '/teams',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listTeams(req.user.orgId))),
)

router.post(
  '/teams',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ body: teamCreate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.createTeam(req.user.orgId, req.body.name), null, 201),
  ),
)

router.patch(
  '/teams/:id',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ params: idParam, body: teamUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updateTeam(req.user.orgId, req.params.id, req.body)),
  ),
)

router.delete(
  '/teams/:id',
  blockInDemo('Changing teams'),
  requirePermission('members', 'manage'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await orgAdminService.deleteTeam(req.user.orgId, req.params.id)
    apiResponse(res, null)
  }),
)

// ---- Pipeline stages ----

router.get(
  '/pipeline-stages',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.getPipelineStages(req.user.orgId))),
)

router.patch(
  '/pipeline-stages',
  blockInDemo('Changing the pipeline'),
  requirePermission('pipeline', 'configure'),
  validate({ body: pipelineStagesUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updatePipelineStages(req.user.orgId, req.body)),
  ),
)

// ---- Email templates ----

router.get(
  '/email-templates',
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.listEmailTemplates(req.user.orgId))),
)

router.post(
  '/email-templates',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ body: emailTemplateCreate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.createEmailTemplate(req.user.orgId, req.body), null, 201),
  ),
)

router.patch(
  '/email-templates/:id',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ params: idParam, body: emailTemplateUpdate }),
  asyncHandler(async (req, res) =>
    apiResponse(res, await orgAdminService.updateEmailTemplate(req.user.orgId, req.params.id, req.body)),
  ),
)

router.delete(
  '/email-templates/:id',
  blockInDemo('Changing email templates'),
  requirePermission('pipeline', 'configure'),
  validate({ params: idParam }),
  asyncHandler(async (req, res) => {
    await orgAdminService.deleteEmailTemplate(req.user.orgId, req.params.id)
    apiResponse(res, null)
  }),
)

// ---- "Me" ----

router.patch(
  '/me',
  validate({ body: profileUpdate }),
  asyncHandler(async (req, res) => apiResponse(res, await orgAdminService.updateProfile(req.user.id, req.body))),
)

router.patch(
  '/me/password',
  blockInDemo('Changing a password'),
  validate({ body: passwordChange }),
  asyncHandler(async (req, res) => {
    await orgAdminService.changePassword(req.user.id, req.body)
    apiResponse(res, null)
  }),
)

export default router
