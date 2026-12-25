// Tasks and Pipeline on a phone: cards with an Edit menu and a first-record action; Calendar: PageHeader with the month
// buttons, and a grid whose columns may shrink (so a long event title can't widen the page at 360px).
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, page, server } from '../../tests/server.js'
import CalendarPage from './calendar/CalendarPage.jsx'
import PipelinePage from './deals/PipelinePage.jsx'
import TasksPage from './tasks/TasksPage.jsx'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'won', label: 'Closed Won', order: 1, closes: 'won' },
]
const CASES = [
  {
    name: 'Tasks',
    noun: 'task',
    Page: TasksPage,
    path: 'activities',
    empty: 'No tasks yet',
    row: { _id: 't1', type: 'task', title: 'Call Acme', status: 'open', assigneeId: '60a000000000000000000001' },
    title: 'Call Acme',
  },
  {
    name: 'Pipeline',
    noun: 'deal',
    Page: PipelinePage,
    path: 'deals',
    empty: 'No deals yet',
    row: { _id: 'd1', title: 'Big deal', value: 100, stageKey: 'new', ownerId: '60a000000000000000000001' },
    title: 'Big deal',
  },
]

// A page's late requests (a refetch as its dialog opens) can land in the next test, so every list is answered.
function serve(path, rows) {
  server.use(
    http.get(`${API}/activities`, () => page(path === 'activities' ? rows : [])),
    http.get(`${API}/deals`, () => page(path === 'deals' ? rows : [])),
    http.get(`${API}/org/pipeline-stages`, () => ok(STAGES)),
    http.get(`${API}/notes`, () => page([])),
    http.get(`${API}/companies`, () => page([])),
    http.get(`${API}/contacts`, () => page([])),
    http.get(`${API}/leads`, () => page([])),
    http.get(`${API}/users`, () => ok([])),
  )
}
function narrow() {
  window.matchMedia = (query) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })
}
afterEach(() => {
  delete window.matchMedia
})

describe.each(CASES)('$name on a phone', ({ name, noun, Page, path, empty, row, title }) => {
  it('shows cards, and the menu opens the edit dialog', async () => {
    narrow()
    serve(path, [row])
    const user = userEvent.setup()
    renderWithProviders(<Page />, { session: makeUser('owner') })
    expect(await screen.findByRole('listitem')).toHaveTextContent(title)
    expect(screen.queryByRole('table')).toBeNull()
    await user.click(screen.getByRole('button', { name: `Actions for ${title}` }))
    await user.click(await screen.findByRole('menuitem', { name: 'Edit' }))
    expect(await screen.findByRole('dialog', { name: `Edit ${noun}` })).toBeInTheDocument()
  })

  it('an empty list offers to create the first one', async () => {
    narrow()
    serve(path, [])
    const user = userEvent.setup()
    renderWithProviders(<Page />, { session: makeUser('owner') })
    await screen.findByText(empty)
    await user.click(screen.getByRole('button', { name: `Create your first ${noun}` }))
    expect(await screen.findByRole('dialog', { name: `New ${noun}` })).toBeInTheDocument()
  })

  it(`has a ${name} h1 with the primary action beside it`, async () => {
    serve(path, [])
    renderWithProviders(<Page />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: `New ${noun}` })).toBeInTheDocument()
  })
})

describe('Calendar on a phone', () => {
  it('has an h1 with the month buttons beside it, and a grid with shrinkable columns', async () => {
    serve('activities', [])
    const { container } = renderWithProviders(<CalendarPage />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name: 'Calendar' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Next month' })).toBeInTheDocument()
    // minmax(0, 1fr): a bare grid-cols-7 is 1fr = minmax(auto, 1fr), which grows with the widest event title.
    expect(container.querySelectorAll('[class*="grid-cols-[repeat(7,minmax(0,1fr))]"]').length).toBeGreaterThan(0)
    expect(container.querySelector('.grid-cols-7')).toBeNull()
  })
})
