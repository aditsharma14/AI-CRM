// The Pipeline page from md up: the board (columns in pipeline order with per-currency totals, closing stages and the
// unknown-stage column included), the owner filter, the Board/List switch, "Show more", and who may move a card.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { afterEach, describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, page, server } from '../../../tests/server.js'
import PipelinePage from './PipelinePage.jsx'

const wide = (matches = true) => {
  window.matchMedia = (query) => ({ matches, media: query, addEventListener() {}, removeEventListener() {} })
}
afterEach(() => {
  delete window.matchMedia
})

const deal = (id, extra = {}) => ({
  _id: id,
  title: `Deal ${id}`,
  value: 100,
  currency: 'USD',
  stageKey: 'new',
  status: 'open',
  ownerId: '60a000000000000000000001',
  ...extra,
})
const col = (key, label, order, extra = {}) => ({
  key,
  label,
  order,
  closes: null,
  count: 0,
  totals: [],
  deals: [],
  ...extra,
})
const BOARD = {
  stages: [
    col('new', 'New', 0, {
      count: 22,
      totals: [
        { currency: 'INR', value: 5000 },
        { currency: 'USD', value: 2000 },
      ],
      deals: [deal('1'), deal('2', { ownerId: 'someone-else' })],
    }),
    col('won', 'Closed Won', 1, {
      closes: 'won',
      count: 1,
      totals: [{ currency: 'USD', value: 700 }],
      deals: [deal('3', { stageKey: 'won', status: 'won', value: 700 })],
    }),
    col('lost', 'Closed Lost', 2, { closes: 'lost' }),
  ],
  orphans: { count: 1, totals: [{ currency: 'USD', value: 9 }], deals: [deal('9', { stageKey: 'gone', value: 9 })] },
}

function serve(board = BOARD) {
  const seen = { boardUrls: [], lists: [] }
  server.use(
    http.get(`${API}/deals/board`, ({ request }) => {
      seen.boardUrls.push(new URL(request.url).search)
      return ok(board)
    }),
    http.get(`${API}/deals`, ({ request }) => {
      seen.lists.push(new URL(request.url).searchParams)
      return page([deal('L1')], { limit: 20, hasMore: false })
    }),
    http.get(`${API}/org/members`, () =>
      ok([
        { _id: '60a000000000000000000001', name: 'Asha Owner', role: 'owner' },
        { _id: 'm2', name: 'Meera', role: 'member' },
      ]),
    ),
    http.get(`${API}/org/pipeline-stages`, () =>
      ok(BOARD.stages.map(({ key, label, order, closes }) => ({ key, label, order, closes }))),
    ),
    http.get(`${API}/notes`, () => page([])),
  )
  return seen
}

/** The board's own columns (the page has other regions: the toast viewport). */
const columnsOf = async () => within(await screen.findByTestId('board')).getAllByRole('region')

describe('Pipeline board', () => {
  it('shows the stages in order with their counts and a total per currency, closing and unknown-stage columns included', async () => {
    wide()
    serve()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    const columns = await columnsOf()
    expect(columns.map((c) => c.getAttribute('aria-label'))).toEqual([
      'New, 22 deals',
      'Closed Won, 1 deal',
      'Closed Lost, 0 deals',
      'Unknown stage, 1 deal',
    ])
    const created = within(columns[0])
    expect(created.getByRole('heading', { name: 'New' })).toBeInTheDocument()
    expect(columns[0]).toHaveTextContent(/₹5,000 · \$2,000/) // INR and USD, each in its own currency
    expect(columns[1]).toHaveTextContent('$700')
    expect(within(columns[3]).getByText('Deal 9')).toBeInTheDocument()
  })

  it('while the board loads it is a named status, "Loading the board" (the visual suite waits on names like it)', async () => {
    wide()
    serve()
    server.use(
      http.get(`${API}/deals/board`, async () => {
        await new Promise((resolve) => setTimeout(resolve, 100))
        return ok(BOARD)
      }),
    )
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    expect(await screen.findByRole('status', { name: 'Loading the board' })).toBeInTheDocument()
    await columnsOf()
    expect(screen.queryByRole('status', { name: 'Loading the board' })).toBeNull()
  })

  it('a card’s Open button opens the deal dialog', async () => {
    wide()
    serve()
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('button', { name: 'Open Deal 1' }))
    expect(await screen.findByRole('dialog', { name: 'Edit deal' })).toBeInTheDocument()
  })

  it('the owner filter asks for that owner’s board', async () => {
    wide()
    const seen = serve()
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await columnsOf()
    await screen.findByRole('option', { name: 'Meera' })
    await user.selectOptions(screen.getByLabelText('Owner'), 'm2')
    await waitFor(() => expect(seen.boardUrls).toContain('?ownerId=m2'))
  })

  it('a member can lift their own cards, not someone else’s', async () => {
    wide()
    serve()
    renderWithProviders(<PipelinePage />, { session: makeUser('member') }) // id 60a000000000000000000004: owns none of these
    const mine = await screen.findByLabelText(/^Deal 2, \$100/)
    expect(mine).toHaveAttribute('aria-disabled', 'true')
    expect(mine).toHaveAccessibleName(/only its owner can move it/)
  })

  it('the owner of a card can lift it (a draggable button), others’ cards are disabled for a member', async () => {
    wide()
    serve()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    const own = await screen.findByLabelText(/^Deal 1, \$100/)
    expect(own).toHaveAttribute('aria-roledescription', 'draggable')
    expect(own).not.toHaveAttribute('aria-disabled')
  })

  it('"Show more" loads the next cards of a column from the list, and keeps the server’s count', async () => {
    wide()
    const seen = serve()
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await columnsOf()
    await user.click(screen.getByRole('button', { name: /Show more \(20\)/ }))
    expect(await screen.findByText('Deal L1')).toBeInTheDocument()
    const params = seen.lists.find((p) => p.get('stageKey') === 'new')
    expect(params.get('sort')).toBe('-createdAt')
    expect(params.get('limit')).toBe('22') // 2 cards loaded + a page of 20
    expect(screen.getByRole('region', { name: 'New, 22 deals' })).toBeInTheDocument()
  })

  it('switches to the list and back; below md there is no board and no switch', async () => {
    wide()
    serve()
    const user = userEvent.setup()
    const { unmount } = renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await columnsOf()
    await user.click(screen.getByRole('button', { name: 'List' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Board' }))
    expect(await columnsOf()).not.toHaveLength(0)
    unmount()

    wide(false)
    serve()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    expect(await screen.findByRole('listitem')).toHaveTextContent('Deal L1')
    expect(screen.queryByRole('button', { name: 'Board' })).toBeNull()
    expect(screen.queryByTestId('board')).toBeNull()
  })

  it('an org with no deals gets the same empty state as the list, with a way to create one', async () => {
    wide()
    serve({
      stages: BOARD.stages.map((s) => ({ ...s, count: 0, totals: [], deals: [] })),
      orphans: { count: 0, totals: [], deals: [] },
    })
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    expect(await screen.findByText(/No deals yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create your first deal' })).toBeInTheDocument()
  })
})
