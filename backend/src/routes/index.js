// @ts-check
// Every router and where app.js mounts it: one list, so app.js, the OpenAPI generator and the test that no router is mounted
// outside it all read the same thing.
import activitiesRoutes from './activities.routes.js'
import aiRoutes from './ai.routes.js'
import authRoutes from './auth.routes.js'
import { companiesRoutes, contactsRoutes, notesRoutes } from './crud.routes.js'
import dealsRoutes from './deals.routes.js'
import { exportsRoutes, importsRoutes } from './imports.routes.js'
import { dashboardRoutes, searchRoutes } from './insights.routes.js'
import integrationsRoutes from './integrations.routes.js'
import leadsRoutes from './leads.routes.js'
import notificationsRoutes from './notifications.routes.js'
import orgAdminRoutes from './orgAdmin.routes.js'

/** @type {[string, import('express').Router][]} */
export const mounts = [
  ['/api/v1/auth', authRoutes],
  ['/api/v1/org', orgAdminRoutes],
  ['/api/v1/leads', leadsRoutes],
  ['/api/v1/deals', dealsRoutes],
  ['/api/v1/activities', activitiesRoutes],
  ['/api/v1/contacts', contactsRoutes],
  ['/api/v1/companies', companiesRoutes],
  ['/api/v1/notes', notesRoutes],
  ['/api/v1/notifications', notificationsRoutes],
  ['/api/v1/search', searchRoutes],
  ['/api/v1/dashboard', dashboardRoutes],
  ['/api/v1/ai', aiRoutes],
  ['/api/v1/integrations', integrationsRoutes],
  ['/api/v1/imports', importsRoutes],
  ['/api/v1/exports', exportsRoutes],
]
