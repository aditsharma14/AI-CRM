// The board's pure model: moving a card between columns moves its value between the per-currency totals too, never
// mutates the cache entry it was given (so a failed move can restore it), and treats no-ops as no-ops.
import { describe, expect, it } from 'vitest'

import { addCards, findCard, moveCard } from './boardModel.js'

const card = (id, value, currency = 'USD', extra = {}) => ({
  _id: id,
  title: id,
  value,
  currency,
  stageKey: 'new',
  status: 'open',
  ...extra,
})
const BOARD = () => ({
  stages: [
    {
      key: 'new',
      label: 'New',
      order: 0,
      closes: null,
      count: 3,
      totals: [
        { currency: 'INR', value: 500 },
        { currency: 'USD', value: 300 },
      ],
      deals: [card('a', 100), card('b', 200), card('c', 500, 'INR')],
    },
    {
      key: 'demo',
      label: 'Demo',
      order: 1,
      closes: null,
      count: 1,
      totals: [{ currency: 'USD', value: 50 }],
      deals: [card('d', 50, 'USD', { stageKey: 'demo' })],
    },
    { key: 'won', label: 'Won', order: 2, closes: 'won', count: 0, totals: [], deals: [] },
  ],
  orphans: { count: 1, totals: [{ currency: 'USD', value: 9 }], deals: [card('o', 9, 'USD', { stageKey: 'gone' })] },
})
const column = (board, key) => board.stages.find((s) => s.key === key)

describe('moveCard', () => {
  it('moves the card, the count and the value between two columns, in the card’s own currency', () => {
    const { board, moved } = moveCard(BOARD(), 'a', 'demo')
    expect(moved).toBe(true)
    expect(column(board, 'new')).toMatchObject({
      count: 2,
      totals: [
        { currency: 'INR', value: 500 },
        { currency: 'USD', value: 200 },
      ],
    })
    expect(column(board, 'demo')).toMatchObject({ count: 2, totals: [{ currency: 'USD', value: 150 }] })
    expect(column(board, 'demo').deals.map((d) => d._id)).toEqual(['a', 'd'])
    expect(findCard(board, 'a')).toMatchObject({ stageKey: 'demo', status: 'open' })
  })

  it('a currency that reaches zero leaves the column’s totals; a new one joins them, sorted', () => {
    const { board } = moveCard(BOARD(), 'c', 'demo')
    expect(column(board, 'new').totals).toEqual([{ currency: 'USD', value: 300 }])
    expect(column(board, 'demo').totals).toEqual([
      { currency: 'INR', value: 500 },
      { currency: 'USD', value: 50 },
    ])
  })

  it('into a closing column the card takes that status; out of it, it reopens', () => {
    const won = moveCard(BOARD(), 'b', 'won').board
    expect(findCard(won, 'b')).toMatchObject({ stageKey: 'won', status: 'won' })
    expect(column(won, 'won')).toMatchObject({ count: 1, totals: [{ currency: 'USD', value: 200 }] })
    expect(findCard(moveCard(won, 'b', 'new').board, 'b')).toMatchObject({ stageKey: 'new', status: 'open' })
  })

  it('a card from the unknown-stage column can be dragged into a real one', () => {
    const { board } = moveCard(BOARD(), 'o', 'new')
    expect(board.orphans).toMatchObject({ count: 0, totals: [], deals: [] })
    expect(column(board, 'new').count).toBe(4)
  })

  it('does not change the board it was given', () => {
    const original = BOARD()
    const snapshot = JSON.stringify(original)
    moveCard(original, 'a', 'won')
    expect(JSON.stringify(original)).toBe(snapshot)
  })

  it('the same column, an unknown card or an unknown column is a no-op', () => {
    const original = BOARD()
    for (const args of [
      ['a', 'new'],
      ['zzz', 'demo'],
      ['a', 'nowhere'],
    ]) {
      const result = moveCard(original, ...args)
      expect(result.moved).toBe(false)
      expect(result.board).toBe(original)
    }
  })
})

describe('addCards', () => {
  it('appends the next page of a column, skipping cards it already has', () => {
    const board = addCards(BOARD(), 'new', [card('c', 500, 'INR'), card('e', 1)])
    expect(column(board, 'new').deals.map((d) => d._id)).toEqual(['a', 'b', 'c', 'e'])
    expect(column(board, 'new').count).toBe(3) // the count and totals are the server's, over all deals
  })
})
