// Settings → Integrations: webhook endpoints, the secret shown once, the delivery log, redelivery; hidden without
// integrations:manage.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import SettingsPage from './SettingsPage.jsx'

const endpoint = (extra = {}) => ({
  _id: 'hook-1',
  url: 'https://hooks.acme.test/nimbus',
  description: 'CRM sync',
  events: ['lead.created'],
  active: true,
  secretHint: 'a1b2',
  previousSecretExpiresAt: null,
  consecutiveFailures: 0,
  disabledAt: null,
  disabledReason: null,
  createdAt: '2026-11-01T00:00:00.000Z',
  updatedAt: '2026-11-01T00:00:00.000Z',
  ...extra,
})
const delivery = (extra = {}) => ({
  _id: 'del-1',
  endpointId: 'hook-1',
  eventType: 'lead.created',
  state: 'dead',
  attempts: 6,
  lastStatus: 500,
  lastError: 'HTTP 500',
  attemptLog: [],
  redeliveries: 0,
  createdAt: '2026-11-02T10:00:00.000Z',
  ...extra,
})

async function openTab(role = 'owner', hooks = [endpoint()]) {
  server.use(http.get(`${API}/integrations/webhooks`, () => ok(hooks)))
  const user = userEvent.setup()
  renderWithProviders(<SettingsPage />, { session: makeUser(role) })
  await user.click(await screen.findByRole('tab', { name: 'Integrations' }))
  return user
}

describe('who sees the tab', () => {
  it.each([
    ['owner', true],
    ['admin', true],
    ['manager', false],
    ['member', false],
  ])('%s: tab shown = %s', async (role, shown) => {
    renderWithProviders(<SettingsPage />, { session: makeUser(role) })
    await screen.findByRole('tab', { name: 'Profile' })
    expect(Boolean(screen.queryByRole('tab', { name: 'Integrations' }))).toBe(shown)
  })
})

describe('endpoints', () => {
  it('lists each endpoint with its status, events and the last four characters of its secret', async () => {
    await openTab('admin', [
      endpoint(),
      endpoint({ _id: 'hook-2', url: 'https://b.acme.test/x', events: ['*'], description: '' }),
    ])
    expect(await screen.findByText('https://hooks.acme.test/nimbus')).toBeInTheDocument()
    // The event list in the form also names it, so the badge is the second one.
    expect(screen.getAllByText('lead.created')).toHaveLength(2)
    expect(screen.getByText('Every event')).toBeInTheDocument()
    expect(screen.getAllByText('Active')).toHaveLength(2)
    expect(screen.getAllByText(/…a1b2/)).toHaveLength(2)
  })

  it('creating one sends the form and shows the secret once, with a warning, until dismissed', async () => {
    let sent
    server.use(
      http.post(`${API}/integrations/webhooks`, async ({ request }) => {
        sent = await request.json()
        return ok({ ...endpoint({ _id: 'hook-9' }), secret: 'whsec_SHOWN-ONCE-1234' }, null, 201)
      }),
    )
    const user = await openTab('owner', [])
    await user.type(await screen.findByLabelText('Endpoint URL'), 'https://hooks.acme.test/in')
    await user.type(screen.getByLabelText('Description'), 'CRM sync')
    await user.click(screen.getByRole('button', { name: 'Add endpoint' }))
    expect(await screen.findByText('whsec_SHOWN-ONCE-1234')).toBeInTheDocument()
    expect(screen.getByText(/will not be shown again/i)).toBeInTheDocument()
    expect(sent).toEqual({ url: 'https://hooks.acme.test/in', events: ['*'], description: 'CRM sync' })
    await user.click(screen.getByRole('button', { name: 'I have saved it' }))
    expect(screen.queryByText('whsec_SHOWN-ONCE-1234')).not.toBeInTheDocument()
  })

  it('checks the form before sending: a URL and at least one event', async () => {
    let calls = 0
    server.use(http.post(`${API}/integrations/webhooks`, () => (calls++, ok({}, null, 201))))
    const user = await openTab('owner', [])
    await user.click(await screen.findByRole('button', { name: 'Add endpoint' }))
    expect(await screen.findByText('URL is required')).toBeInTheDocument()
    await user.click(screen.getByLabelText('All events'))
    await user.type(screen.getByLabelText('Endpoint URL'), 'https://x.test/')
    await user.click(screen.getByRole('button', { name: 'Add endpoint' }))
    expect(await screen.findByText('Choose at least one event')).toBeInTheDocument()
    expect(calls).toBe(0)
  })

  it('an address the server refuses (SSRF guard) is a field error on the URL', async () => {
    server.use(
      http.post(`${API}/integrations/webhooks`, () =>
        fail(400, 'UNSAFE_URL', 'The address 127.0.0.1 is not allowed (loopback).'),
      ),
    )
    const user = await openTab('owner', [])
    await user.type(await screen.findByLabelText('Endpoint URL'), 'https://127.0.0.1/hook')
    await user.click(screen.getByRole('button', { name: 'Add endpoint' }))
    const message = await screen.findByText('The address 127.0.0.1 is not allowed (loopback).')
    expect(screen.getByLabelText('Endpoint URL')).toHaveAttribute('aria-invalid', 'true')
    expect(message).toBeInTheDocument()
  })

  it('rotating the secret asks first, then shows the new secret once', async () => {
    server.use(
      http.post(`${API}/integrations/webhooks/hook-1/rotate-secret`, () =>
        ok({ ...endpoint(), secret: 'whsec_ROTATED-5678', previousSecretExpiresAt: '2026-11-03T00:00:00.000Z' }),
      ),
    )
    const user = await openTab()
    await user.click(await screen.findByRole('button', { name: 'Rotate secret for https://hooks.acme.test/nimbus' }))
    await user.click(await screen.findByRole('button', { name: 'Rotate' }))
    expect(await screen.findByText('whsec_ROTATED-5678')).toBeInTheDocument()
  })

  it('a switched-off endpoint shows why, and can be switched back on', async () => {
    let patched
    server.use(
      http.patch(`${API}/integrations/webhooks/hook-1`, async ({ request }) => {
        patched = await request.json()
        return ok(endpoint())
      }),
    )
    const user = await openTab('owner', [
      endpoint({ active: false, disabledReason: '10 failed deliveries in a row', consecutiveFailures: 10 }),
    ])
    expect(await screen.findByText('Off')).toBeInTheDocument()
    expect(screen.getByText('10 failed deliveries in a row')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Resume https://hooks.acme.test/nimbus' }))
    await waitFor(() => expect(patched).toEqual({ active: true }))
  })

  it('deleting asks first', async () => {
    let deleted = false
    server.use(http.delete(`${API}/integrations/webhooks/hook-1`, () => ((deleted = true), ok({ deleted: true }))))
    const user = await openTab()
    await user.click(await screen.findByRole('button', { name: 'Delete https://hooks.acme.test/nimbus' }))
    expect(deleted).toBe(false)
    await user.click(await screen.findByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(deleted).toBe(true))
  })
})

describe('delivery log', () => {
  it('shows deliveries with their state and last result, and redelivers one', async () => {
    let redelivered = 0
    server.use(
      http.get(`${API}/integrations/webhooks/hook-1/deliveries`, () =>
        ok([delivery(), delivery({ _id: 'del-2', state: 'done', attempts: 1, lastStatus: 200, lastError: null })]),
      ),
      http.post(`${API}/integrations/webhooks/hook-1/deliveries/del-1/redeliver`, () => {
        redelivered += 1
        return ok(delivery({ state: 'queued', attempts: 0 }))
      }),
    )
    const user = await openTab()
    await user.click(await screen.findByRole('button', { name: 'Deliveries for https://hooks.acme.test/nimbus' }))
    const rows = await screen.findAllByRole('row')
    expect(within(rows[1]).getByText('Dead')).toBeInTheDocument()
    expect(within(rows[1]).getByText('HTTP 500')).toBeInTheDocument()
    expect(within(rows[2]).getByText('Delivered')).toBeInTheDocument()
    await user.click(within(rows[1]).getByRole('button', { name: 'Redeliver' }))
    await waitFor(() => expect(redelivered).toBe(1))
  })

  it('purges dead deliveries on request', async () => {
    const purge = vi.fn(() => ok({ purged: 1 }))
    server.use(
      http.get(`${API}/integrations/webhooks/hook-1/deliveries`, () => ok([delivery()])),
      http.post(`${API}/integrations/webhooks/hook-1/deliveries/purge-dead`, purge),
    )
    const user = await openTab()
    await user.click(await screen.findByRole('button', { name: 'Deliveries for https://hooks.acme.test/nimbus' }))
    await user.click(await screen.findByRole('button', { name: 'Purge dead' }))
    await waitFor(() => expect(purge).toHaveBeenCalled())
  })
})
