// Contacts and Companies on a phone: cards with an Edit menu, and an empty list that offers the first record.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, page, server } from '../../tests/server.js'
import CompaniesPage from './companies/CompaniesPage.jsx'
import ContactsPage from './contacts/ContactsPage.jsx'

const CASES = [
  {
    name: 'Contacts',
    noun: 'contact',
    Page: ContactsPage,
    path: 'contacts',
    row: {
      _id: 'c1',
      name: 'Jordan Rivera',
      email: 'j@acme.test',
      title: 'VP',
      ownerId: '60a000000000000000000001',
      companyId: { name: 'Acme' },
    },
  },
  {
    name: 'Companies',
    noun: 'company',
    Page: CompaniesPage,
    path: 'companies',
    row: {
      _id: 'k1',
      name: 'Acme Industrial',
      domain: 'acme.test',
      industry: 'Manufacturing',
      size: '51-200',
      ownerId: '60a000000000000000000001',
    },
  },
]

// The contact form lists companies for its picker, the company dialog its contacts, and every record its notes.
function serve(path, rows) {
  server.use(
    http.get(`${API}/${path}`, () => page(rows)),
    http.get(`${API}/companies`, () => page(path === 'companies' ? rows : [])),
    http.get(`${API}/contacts`, () => page(path === 'contacts' ? rows : [])),
    http.get(`${API}/notes`, () => page([])),
  )
}

function narrow() {
  window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })
}
afterEach(() => {
  delete window.matchMedia
})

describe.each(CASES)('$name on a phone', ({ name, noun, Page, path, row }) => {
  it('shows cards, and the menu opens the edit dialog', async () => {
    narrow()
    serve(path, [row])
    const user = userEvent.setup()
    renderWithProviders(<Page />, { session: makeUser('owner') })
    expect(await screen.findByRole('listitem')).toHaveTextContent(row.name)
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: `Actions for ${row.name}` }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(await screen.findByRole('dialog', { name: `Edit ${noun}` })).toBeInTheDocument()
  })

  it('an empty list offers to create the first one', async () => {
    narrow()
    serve(path, [])
    const user = userEvent.setup()
    renderWithProviders(<Page />, { session: makeUser('owner') })
    await screen.findByText(`No ${path} yet`)
    await user.click(screen.getByRole('button', { name: `Create your first ${noun}` }))
    expect(await screen.findByRole('dialog', { name: `New ${noun}` })).toBeInTheDocument()
  })

  it(`the page has a ${name} h1 with the primary action beside it`, async () => {
    serve(path, [])
    renderWithProviders(<Page />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `New ${noun}` })).toBeInTheDocument()
  })
})
