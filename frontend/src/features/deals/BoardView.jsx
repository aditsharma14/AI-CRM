// The pipeline board's loading, error and empty states around Board itself (split out of PipelinePage.jsx).
import { lazy, Suspense } from 'react'

import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Button } from '../../components/ui/Button.jsx'

// dnd-kit lives in this chunk only, and a phone (which gets the list) never downloads it.
const Board = lazy(() => import('./Board.jsx'))

/** The board's loading, error and empty states around Board itself. */
export function BoardView({ board, ownerId, onOpen, onNotice, onCreate }) {
  if (board.isLoading)
    return (
      <p role="status" aria-label="Loading the board" className="py-10 text-center text-sm text-muted">
        Loading the board…
      </p>
    )
  if (board.isError) return <ErrorAlert message="Couldn't load the board. Please try again." />
  const { stages, orphans } = board.data
  const total = stages.reduce((n, s) => n + s.count, orphans.count)
  if (total === 0 && !ownerId) {
    return (
      <div className="py-10 text-center text-sm text-muted">
        <p>No deals yet. Convert a lead or create a deal directly to start the pipeline.</p>
        <Button className="mt-3" onClick={onCreate}>
          Create your first deal
        </Button>
      </div>
    )
  }
  return (
    <Suspense
      fallback={
        <p role="status" aria-label="Loading the board" className="py-10 text-center text-sm text-muted">
          Loading the board…
        </p>
      }
    >
      <Board board={board.data} ownerId={ownerId} onOpen={onOpen} onNotice={onNotice} />
    </Suspense>
  )
}
