// A move on the board: applied at once (the card, the counts and the per-currency totals), sent with an
// Idempotency-Key, and put back with the right words when the server says 409 or 403.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import { useBoard, useMoveDeal } from './useBoard.js'

const card = (id, value, currency, stageKey) => ({
  _id: id,
  title: id,
  value,
  currency,
  stageKey,
  status: 'open',
  ownerId: '60a000000000000000000001',
})
const BOARD = () => ({
  stages: [
    {
      key: 'new',
      label: 'New',
      order: 0,
      closes: null,
      count: 2,
      totals: [{ currency: 'USD', value: 300 }],
      deals: [card('a', 100, 'USD', 'new'), card('b', 200, 'USD', 'new')],
    },
    { key: 'won', label: 'Won', order: 1, closes: 'won', count: 0, totals: [], deals: [] },
  ],
  orphans: { count: 0, totals: [], deals: [] },
})

function Harness({ onFailure }) {
  const board = useBoard()
  const move = useMoveDeal({ onFailure })
  if (!board.data) return <p>loading</p>
  return (
    <div>
      {board.data.stages.map((s) => (
        <p key={s.key} data-testid={s.key}>
          {s.key}: {s.count} / {s.totals.map((t) => `${t.currency}${t.value}`).join(',') || 'none'} /{' '}
          {s.deals.map((d) => d._id).join(',')}
        </p>
      ))}
      <button onClick={() => move.mutate({ id: 'a', stageKey: 'won' })}>move a to won</button>
    </div>
  )
}

/** The server's side of a move: `answer` decides, the board it serves afterwards is `after`. */
function serve({ answer, after = BOARD() }) {
  const seen = { keys: [], moves: 0 }
  let moved = false
  server.use(
    http.get(`${API}/deals/board`, () => ok(moved ? after : BOARD())),
    http.patch(`${API}/deals/:id/move-stage`, async ({ request }) => {
      seen.keys.push(request.headers.get('Idempotency-Key'))
      seen.moves += 1
      const res = await answer()
      if (res.ok) moved = true
      return res
    }),
  )
  return seen
}
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const text = (id) => screen.getByTestId(id).textContent

describe('useMoveDeal', () => {
  it('moves the card and its value between the columns before the server answers, and sends an Idempotency-Key', async () => {
    const seen = serve({
      answer: async () => {
        await wait(150)
        return ok({ _id: 'a' })
      },
      after: {
        ...BOARD(),
        stages: [
          {
            ...BOARD().stages[0],
            count: 1,
            totals: [{ currency: 'USD', value: 200 }],
            deals: [card('b', 200, 'USD', 'new')],
          },
          {
            ...BOARD().stages[1],
            count: 1,
            totals: [{ currency: 'USD', value: 100 }],
            deals: [{ ...card('a', 100, 'USD', 'won'), status: 'won' }],
          },
        ],
      },
    })
    const user = userEvent.setup()
    renderWithProviders(<Harness onFailure={() => {}} />, { session: makeUser('owner') })
    expect(await screen.findByTestId('new')).toHaveTextContent('new: 2 / USD300 / a,b')
    await user.click(screen.getByText('move a to won'))
    // Before the 150 ms response: already moved.
    await waitFor(() => expect(text('new')).toBe('new: 1 / USD200 / b'))
    expect(text('won')).toBe('won: 1 / USD100 / a')
    await waitFor(() => expect(seen.moves).toBe(1))
    expect(seen.keys[0]).toMatch(/^[0-9a-f-]{36}$/)
    await waitFor(() => expect(text('won')).toBe('won: 1 / USD100 / a')) // the refetch agrees
  })

  it('409: puts the card and the totals back, refetches, and says someone else moved it', async () => {
    serve({ answer: async () => fail(409, 'CONFLICT', 'This deal was moved by someone else.') })
    const messages = []
    const user = userEvent.setup()
    renderWithProviders(<Harness onFailure={(m) => messages.push(m)} />, { session: makeUser('owner') })
    await screen.findByTestId('new')
    await user.click(screen.getByText('move a to won'))
    await waitFor(() => expect(messages).toHaveLength(1))
    expect(messages[0]).toMatch(/moved by someone else/)
    await waitFor(() => expect(text('new')).toBe('new: 2 / USD300 / a,b'))
    expect(text('won')).toBe('won: 0 / none / ')
  })

  it('403: rolls back and says it is not the user’s deal', async () => {
    serve({ answer: async () => fail(403, 'FORBIDDEN', 'You can only change records you own.') })
    const messages = []
    const user = userEvent.setup()
    renderWithProviders(<Harness onFailure={(m) => messages.push(m)} />, { session: makeUser('member') })
    await screen.findByTestId('new')
    await user.click(screen.getByText('move a to won'))
    await waitFor(() => expect(messages).toEqual(['You can only move deals you own.']))
    await waitFor(() => expect(text('new')).toBe('new: 2 / USD300 / a,b'))
  })

  it('any other failure rolls back with the server’s message, or a generic one for a 5xx', async () => {
    serve({ answer: async () => fail(500, 'INTERNAL_ERROR', 'boom') })
    const messages = []
    const user = userEvent.setup()
    renderWithProviders(<Harness onFailure={(m) => messages.push(m)} />, { session: makeUser('owner') })
    await screen.findByTestId('new')
    await user.click(screen.getByText('move a to won'))
    await waitFor(() => expect(messages).toEqual(["Couldn't move the deal. Try again."]))
    await waitFor(() => expect(text('new')).toBe('new: 2 / USD300 / a,b'))
  })
})
