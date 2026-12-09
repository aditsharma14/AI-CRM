// The board's data and its one write. A move is applied to every cached board at once, before the server answers, and
// put back if it refuses; the server's answer (a refetch) always has the last word.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../../api/client.js'
import { moveStage } from '../../api/mutations.js'
import { apiErrorMessage } from '../../lib/utils.js'
import { moveCard } from './boardModel.js'

/** Under ['deals'], so everything that invalidates the deals (a create, an edit, a dialog move) refetches the board. */
export const boardKey = (ownerId) => ['deals', 'board', ownerId ?? 'all']

/** GET /deals/board: every stage with its totals and first cards. Refetched when the tab regains focus (the default). */
export function useBoard(ownerId, { enabled = true } = {}) {
  return useQuery({
    enabled,
    queryKey: boardKey(ownerId),
    queryFn: async () => (await api.get('/deals/board', { params: ownerId ? { ownerId } : {} })).data.data,
  })
}

/** What the user is told when the server refuses a move, by the reason. */
export function moveFailure(err) {
  const status = err?.response?.status
  if (status === 409) return 'This deal was moved by someone else. The board has been refreshed.'
  if (status === 403) return 'You can only move deals you own.'
  if (status === 404) return 'This deal no longer exists. The board has been refreshed.'
  return apiErrorMessage(err, { serverError: "Couldn't move the deal. Try again." })
}

/**
 * Moves a deal to a stage through PATCH /deals/:id/move-stage (an Idempotency-Key goes with every call: mutations.js).
 * Optimistic: the card, the counts and the per-currency totals change at once; a failure restores the boards as they
 * were and calls `onFailure` with the reason (409, 403 and the rest each get their own words).
 * @param {{ onFailure: (message: string) => void }} options
 */
export function useMoveDeal({ onFailure }) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: moveStage,
    onMutate: async ({ id, stageKey }) => {
      await queryClient.cancelQueries({ queryKey: ['deals', 'board'] })
      const before = queryClient.getQueriesData({ queryKey: ['deals', 'board'] })
      for (const [key, board] of before) {
        if (!board) continue
        const { board: next, moved } = moveCard(board, id, stageKey)
        if (moved) queryClient.setQueryData(key, next)
      }
      return { before }
    },
    onError: (err, _vars, context) => {
      for (const [key, board] of context?.before ?? []) queryClient.setQueryData(key, board)
      if (err?.response?.status === 409) queryClient.invalidateQueries({ queryKey: ['org', 'pipeline-stages'] })
      onFailure(moveFailure(err))
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['deals'] }),
  })
}
