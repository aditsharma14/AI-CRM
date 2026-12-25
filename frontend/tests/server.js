// @ts-check
// MSW server shared by every test. The envelope builders live with the demo's handlers (src/demo/envelope.js), so
// tests and the demo answer in exactly the same shape.
import { http } from 'msw'
import { setupServer } from 'msw/node'

import { page } from '../src/demo/envelope.js'

export { fail, ok, page } from '../src/demo/envelope.js'

/** Same-origin prefix the axios instance in src/api/client.js uses. */
export const API = '/api/v1'

// Every page that signs in asks whether this server is a demo (GET /auth/demo); a plain server says no. A test about the
// buttons overrides this with server.use.
export const server = setupServer(
  http.get('/api/v1/auth/demo', () =>
    Response.json({ success: true, data: { enabled: false, accounts: [] }, error: null, meta: null }),
  ),
  // Settings → Members lists the pending invites for anyone who manages members; most tests have none.
  http.get('/api/v1/org/invites', () => Response.json({ success: true, data: [], error: null, meta: null })),
  // The owner and company pickers in every record form load the members and a first page of companies and contacts; a test about them
  // overrides these with server.use.
  http.get('/api/v1/org/members', () => Response.json({ success: true, data: [], error: null, meta: null })),
  http.get('/api/v1/companies', () => page([])),
  http.get('/api/v1/contacts', () => page([])),
  // The lead page offers the org's email templates (D20); most tests have none.
  http.get('/api/v1/org/email-templates', () => Response.json({ success: true, data: [], error: null, meta: null })),
)

/**
 * Serves GET `path` with `rows` and records each request's query string, so a
 * test can assert exactly which filters the UI sent.
 * @param {string} path e.g. '/leads' (API prefix added here)
 * @param {unknown[]} [rows]
 * @returns {Record<string, string>[]} Live list: one entry per request, query params as a plain object.
 */
export function recordList(path, rows = []) {
  /** @type {Record<string, string>[]} */
  const seen = []
  server.use(
    http.get(`${API}${path}`, ({ request }) => {
      seen.push(Object.fromEntries(new URL(request.url).searchParams))
      return page(rows)
    }),
  )
  return seen
}
