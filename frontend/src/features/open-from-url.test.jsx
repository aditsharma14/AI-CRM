// A list page given ?open=<id> opens that record's own edit dialog (the chat's citation chips link here), then drops the
// parameter so a reload or Back does not reopen it. A record that is gone changes nothing but the URL.
import { screen, waitFor } from '@testing-library/react'
import { http } from 'msw'
import { useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../tests/server.js'
import CompaniesPage from './companies/CompaniesPage.jsx'
import ContactsPage from './contacts/ContactsPage.jsx'
import PipelinePage from './deals/PipelinePage.jsx'

const Search = () => <output data-testid="search">{useLocation().search}</output>

const CASES = [
  {
    name: 'contact',
    Page: ContactsPage,
    path: '/contacts',
    dialog: 'Edit contact',
    record: { _id: 'c1', name: 'Pat Buyer', ownerId: '60a000000000000000000001', companyId: null },
    field: 'Name',
    value: 'Pat Buyer',
  },
  {
    name: 'company',
    Page: CompaniesPage,
    path: '/companies',
    dialog: 'Edit company',
    record: { _id: 'co1', name: 'Globex', ownerId: '60a000000000000000000001' },
    field: 'Name',
    value: 'Globex',
  },
  {
    name: 'deal',
    Page: PipelinePage,
    path: '/deals',
    dialog: 'Edit deal',
    record: {
      _id: 'd1',
      title: 'Globex rollout',
      value: 100,
      currency: 'USD',
      stageKey: 'new',
      status: 'open',
      ownerId: '60a000000000000000000001',
    },
    field: 'Title',
    value: 'Globex rollout',
  },
]

function serve({ path, record }, found = true) {
  server.use(
    http.get(`${API}${path}/:id`, ({ params }) =>
      found && params.id === record._id ? ok(record) : fail(404, 'NOT_FOUND', 'Not found.'),
    ),
    http.get(`${API}${path}`, () => page([])),
    http.get(`${API}/companies`, () => page([])),
    http.get(`${API}/deals/board`, () =>
      ok({
        stages: [{ key: 'new', label: 'New', order: 0, closes: null, count: 0, totals: [], deals: [] }],
        orphans: null,
      }),
    ),
    http.get(`${API}/org/members`, () => ok([{ _id: '60a000000000000000000001', name: 'Asha Owner', role: 'owner' }])),
    http.get(`${API}/org/pipeline-stages`, () => ok([{ key: 'new', label: 'New', order: 0, closes: null }])),
    http.get(`${API}/notes`, () => page([])),
  )
}

describe('?open=<id> on a list page', () => {
  it.each(CASES)('opens the $name in its own edit dialog, then drops the parameter', async (c) => {
    serve(c)
    renderWithProviders(
      <>
        <c.Page />
        <Search />
      </>,
      { session: makeUser('owner'), route: `${c.path}?open=${c.record._id}` },
    )
    const dialog = await screen.findByRole('dialog', { name: c.dialog })
    expect(await screen.findByDisplayValue(c.value)).toBeInTheDocument()
    expect(dialog).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/))
  })

  it.each(CASES)('a $name that no longer exists opens nothing and still drops the parameter', async (c) => {
    serve(c, false)
    renderWithProviders(
      <>
        <c.Page />
        <Search />
      </>,
      { session: makeUser('owner'), route: `${c.path}?open=${c.record._id}` },
    )
    await waitFor(() => expect(screen.getByTestId('search')).toHaveTextContent(/^$/))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
