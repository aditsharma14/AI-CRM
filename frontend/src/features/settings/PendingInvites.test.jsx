// Settings → Members: pending invites can be seen and revoked (audit R1-11). Only people who may manage members see them,
// an admin gets no Revoke on an admin invite (membership.js), a failed revoke is shown, and the list follows a new invite.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import SettingsPage from './SettingsPage.jsx'

const INVITES = [
  {
    id: 'i1',
    email: 'typo@acme.tset',
    role: 'member',
    expiresAt: '2027-01-01T00:00:00.000Z',
    createdAt: '2026-12-20T00:00:00.000Z',
  },
  {
    id: 'i2',
    email: 'future.admin@acme.test',
    role: 'admin',
    expiresAt: '2027-01-02T00:00:00.000Z',
    createdAt: '2026-12-21T00:00:00.000Z',
  },
]

function serve(invites = INVITES) {
  let rows = [...invites]
  const asked = []
  server.use(
    http.get(`${API}/org/members`, () => ok([makeMember('owner'), makeMember('admin')])),
    http.get(`${API}/org/teams`, () => ok([])),
    http.get(`${API}/org/invites`, () => {
      asked.push(true)
      return ok(rows)
    }),
    http.delete(`${API}/org/invites/:id`, ({ params }) => {
      rows = rows.filter((r) => r.id !== params.id)
      return ok(null)
    }),
  )
  return { asked, remaining: () => rows }
}

async function open(role) {
  const user = userEvent.setup()
  renderWithProviders(<SettingsPage />, { session: makeUser(role) })
  await user.click(await screen.findByRole('tab', { name: 'Members & Teams' }))
  return user
}

describe('Pending invites', () => {
  it('lists each pending invite with its address and role, for someone who manages members', async () => {
    serve()
    await open('owner')
    const section = await screen.findByRole('region', { name: 'Pending invites' })
    expect(within(section).getByText('typo@acme.tset')).toBeInTheDocument()
    expect(within(section).getByText('future.admin@acme.test')).toBeInTheDocument()
    expect(within(section).getByText('member')).toBeInTheDocument()
    expect(within(section).getByText('admin')).toBeInTheDocument()
  })

  it('a manager (who cannot manage members) sees no list and the page never asks for it', async () => {
    const { asked } = serve()
    await open('manager')
    await screen.findByRole('heading', { name: 'Members' })
    expect(screen.queryByRole('region', { name: 'Pending invites' })).toBeNull()
    expect(asked).toHaveLength(0)
  })

  it('says so when there is none', async () => {
    serve([])
    await open('owner')
    expect(await screen.findByText('No pending invites.')).toBeInTheDocument()
  })

  it('revoking asks first, then removes the invite and refreshes the list', async () => {
    const { remaining } = serve()
    const user = await open('owner')
    await user.click(await screen.findByRole('button', { name: 'Revoke invite for typo@acme.tset' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/typo@acme.tset/)).toBeInTheDocument()
    expect(remaining()).toHaveLength(2) // nothing yet: the dialog asked first
    await user.click(within(dialog).getByRole('button', { name: 'Revoke' }))
    await waitFor(() => expect(screen.queryByText('typo@acme.tset')).toBeNull())
    expect(remaining().map((r) => r.id)).toEqual(['i2'])
  })

  it('an admin gets no Revoke on an admin invite, but does on a member invite', async () => {
    serve()
    await open('admin')
    await screen.findByText('typo@acme.tset')
    expect(screen.getByRole('button', { name: 'Revoke invite for typo@acme.tset' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Revoke invite for future.admin@acme.test' })).toBeNull()
  })

  it('a refused revoke is shown and the invite stays', async () => {
    serve()
    server.use(
      http.delete(`${API}/org/invites/:id`, () => fail(403, 'FORBIDDEN', 'Only the owner can revoke an admin invite.')),
    )
    const user = await open('owner')
    await user.click(await screen.findByRole('button', { name: 'Revoke invite for typo@acme.tset' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Revoke' }))
    expect(await screen.findByText('Only the owner can revoke an admin invite.')).toBeInTheDocument()
    expect(screen.getByText('typo@acme.tset')).toBeInTheDocument()
  })

  it('a failed load shows an error with Retry', async () => {
    serve()
    server.use(http.get(`${API}/org/invites`, () => fail(500, 'INTERNAL_ERROR', 'boom')))
    await open('owner')
    const section = await screen.findByRole('region', { name: 'Pending invites' })
    expect(await within(section).findByRole('button', { name: 'Retry' })).toBeInTheDocument()
  })
})
