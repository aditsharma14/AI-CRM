// Leads on a phone: cards with an actions menu (Open lead page, Edit); an empty list offers the first lead; the primary action is in the header.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, page, server } from '../../../tests/server.js'
import LeadsPage from './LeadsPage.jsx'

const LEAD = {
  _id: 'l1',
  name: 'Acme',
  email: 'a@acme.test',
  status: 'new',
  score: 3,
  ownerId: '60a000000000000000000001',
  createdAt: '2026-10-01',
}

function narrow() {
  window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })
}
afterEach(() => {
  delete window.matchMedia
})

describe('Leads on a phone', () => {
  it('shows cards, and the menu opens the lead page or the edit dialog', async () => {
    narrow()
    server.use(
      http.get(`${API}/leads`, () => page([LEAD])),
      http.get(`${API}/notes`, () => page([])),
    )
    const user = userEvent.setup()
    renderWithProviders(<LeadsPage />, { session: makeUser('owner') })
    expect(await screen.findByRole('listitem')).toHaveTextContent('Acme')
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Actions for Acme' }))
    expect(await screen.findByRole('menuitem', { name: 'Open lead page' })).toBeInTheDocument()
    await user.click(screen.getByRole('menuitem', { name: 'Edit' }))
    expect(await screen.findByRole('dialog', { name: 'Edit lead' })).toBeInTheDocument()
  })

  it('an empty list says so and offers to create the first lead', async () => {
    narrow()
    server.use(http.get(`${API}/leads`, () => page([])))
    const user = userEvent.setup()
    renderWithProviders(<LeadsPage />, { session: makeUser('owner') })
    await screen.findByText('No leads yet')
    await user.click(screen.getByRole('button', { name: 'Create your first lead' }))
    expect(await screen.findByRole('dialog', { name: 'New lead' })).toBeInTheDocument()
  })

  it('the page has one h1 and the New lead action beside it', async () => {
    server.use(http.get(`${API}/leads`, () => page([])))
    renderWithProviders(<LeadsPage />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name: 'Leads' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'New lead' })).toBeInTheDocument()
  })
})
