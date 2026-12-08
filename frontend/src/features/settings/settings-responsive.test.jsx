// Settings on a phone: the page header, an invite form that stacks below sm, and rows that can wrap.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import SettingsPage from './SettingsPage.jsx'

function serve() {
  server.use(
    http.get(`${API}/org`, () => ok({ _id: 'org-1', name: 'Acme' })),
    http.get(`${API}/org/members`, () => ok([makeMember('owner')])),
    http.get(`${API}/org/teams`, () => ok([{ _id: 't1', name: 'Sales', memberIds: [] }])),
    http.get(`${API}/org/pipeline-stages`, () => ok([{ key: 'new', label: 'New', order: 0 }])),
    http.get(`${API}/org/email-templates`, () => ok([{ _id: 'e1', name: 'Welcome', subject: 'Hi' }])),
  )
}

describe('Settings on a phone', () => {
  it('has the Settings h1 above its tabs', async () => {
    serve()
    renderWithProviders(<SettingsPage />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Profile' })).toBeInTheDocument()
  })

  it('the invite form stacks on a phone and goes into a row from sm up', async () => {
    serve()
    const user = userEvent.setup()
    renderWithProviders(<SettingsPage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('tab', { name: 'Members & Teams' }))
    const form = (await screen.findByRole('button', { name: 'Invite' })).closest('form')
    expect(form).toHaveClass('flex-col', 'sm:flex-row')
  })

  it('a member row wraps below sm instead of squeezing the email', async () => {
    serve()
    const user = userEvent.setup()
    renderWithProviders(<SettingsPage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('tab', { name: 'Members & Teams' }))
    const member = makeMember('owner')
    const row = (await screen.findByText(member.email)).closest('div[class*="sm:flex-row"]')
    expect(row).not.toBeNull()
  })
})
