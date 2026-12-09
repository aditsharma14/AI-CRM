// The Kanban board's data, as GET /deals/board returns it, and the pure edits the page makes to it while a move is in
// flight. Nothing here touches React or the network; every function returns a new board and leaves its input alone, so
// a failed move restores the cache entry it was handed.

/** @typedef {{ currency: string, value: number }} Total */
/** @typedef {{ _id: string, value: number, currency: string, stageKey: string, status: string, ownerId?: string }} Card */
/** @typedef {{ count: number, totals: Total[], deals: Card[] }} Column */
/** @typedef {{ stages: (Column & { key: string, closes: 'won' | 'lost' | null })[], orphans: Column }} Board */

const byCurrency = (a, b) => a.currency.localeCompare(b.currency)

/** @returns {Total[]} `totals` with `delta` added to `currency`'s value; a currency that reaches zero is dropped. */
function adjusted(totals, currency, delta) {
  const next = totals.map((t) => ({ ...t }))
  const existing = next.find((t) => t.currency === currency)
  if (existing) existing.value += delta
  else next.push({ currency, value: delta })
  return next.filter((t) => t.value !== 0).sort(byCurrency)
}

/** @returns {Card | undefined} The card with this id, wherever on the board it is. */
export function findCard(board, dealId) {
  for (const column of [...board.stages, board.orphans]) {
    const card = column.deals.find((d) => d._id === dealId)
    if (card) return card
  }
  return undefined
}

/**
 * The board as it will be once `dealId` is in the stage `toKey`: the card on top of that column with the status the
 * stage gives it (a closing stage closes it, any other reopens it), the counts, and the value moved between the
 * columns' per-currency totals. The server's refetch replaces all of it, so this only has to be right for a moment.
 * @param {Board} board
 * @param {string} dealId
 * @param {string} toKey
 * @returns {{ board: Board, moved: boolean }} `moved` is false, with the same board, for a no-op.
 */
export function moveCard(board, dealId, toKey) {
  const target = board.stages.find((s) => s.key === toKey)
  const card = findCard(board, dealId)
  if (!target || !card || card.stageKey === toKey) return { board, moved: false }
  const moved = { ...card, stageKey: toKey, status: target.closes ?? 'open' }
  const leave = (column) => ({
    ...column,
    count: column.count - 1,
    totals: adjusted(column.totals, card.currency, -card.value),
    deals: column.deals.filter((d) => d._id !== dealId),
  })
  const holds = (column) => column.deals.some((d) => d._id === dealId)
  return {
    moved: true,
    board: {
      stages: board.stages.map((column) => {
        const left = holds(column) ? leave(column) : column
        if (column.key !== toKey) return left
        return {
          ...left,
          count: left.count + 1,
          totals: adjusted(left.totals, card.currency, card.value),
          deals: [moved, ...left.deals],
        }
      }),
      orphans: holds(board.orphans) ? leave(board.orphans) : board.orphans,
    },
  }
}

/**
 * Appends a column's next page of cards. Count and totals stay as the server gave them: they already cover every deal.
 * @param {Board} board
 * @param {string} stageKey
 * @param {Card[]} cards
 * @returns {Board}
 */
export function addCards(board, stageKey, cards) {
  return {
    ...board,
    stages: board.stages.map((column) => {
      if (column.key !== stageKey) return column
      const have = new Set(column.deals.map((d) => d._id))
      return { ...column, deals: [...column.deals, ...cards.filter((c) => !have.has(c._id))] }
    }),
  }
}
