// Deleting a company or a contact says how many records it will unlink (ADR 0040), from GET /<resource>/:id/links.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, page, server } from '../../tests/server.js'
import CompaniesPage from './companies/CompaniesPage.jsx'
import ContactsPage from './contacts/ContactsPage.jsx'

const CASES = [
  {
    noun: 'company',
    Page: CompaniesPage,
    record: { _id: 'co1', name: 'Globex', ownerId: '60a000000000000000000001' },
    list: 'companies',
    links: { leads: 2, contacts: 1, deals: 1 },
    says: /unlink 2 leads, 1 contact, 1 deal/,
    extra: [http.get(`${API}/notes`, () => page([]))],
  },
  {
    noun: 'contact',
    Page: ContactsPage,
    record: { _id: 'c1', name: 'Pat Buyer', ownerId: '60a000000000000000000001' },
    list: 'contacts',
    links: { deals: 3 },
    says: /taken out of 3 deals/,
    extra: [http.get(`${API}/companies`, () => page([])), http.get(`${API}/notes`, () => page([]))],
  },
]

describe.each(CASES)('deleting a $noun', ({ noun, Page, record, list, links, says, extra }) => {
  it('says what it will unlink', async () => {
    server.use(
      http.get(`${API}/${list}`, () => page([record])),
      http.get(`${API}/${list}/:id/links`, () => ok(links)),
      ...extra,
    )
    const user = userEvent.setup()
    renderWithProviders(<Page />, { session: makeUser('owner') })
    await user.click(await screen.findByText(record.name))
    const edit = within(await screen.findByRole('dialog', { name: `Edit ${noun}` }))
    await user.click(edit.getByRole('button', { name: 'Delete' }))
    const confirm = within(await screen.findByRole('dialog', { name: `Delete this ${noun}?` }))
    expect(await confirm.findByText(says)).toBeInTheDocument()
  })
})
