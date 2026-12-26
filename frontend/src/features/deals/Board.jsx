// The Kanban board: one column per pipeline stage (closing stages too), cards you drag between them with the mouse,
// a finger or the keyboard (space to lift, left and right to choose a stage, space to drop, escape to cancel). The drop
// is PATCH /deals/:id/move-stage, applied optimistically by useMoveDeal. Loaded only from the Pipeline page's chunk.
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  pointerWithin,
  rectIntersection,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import { useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { useSession } from '../../context/useSession.js'
import { canModifyRecord } from '../../lib/constants.js'
import { cn, formatCurrency } from '../../lib/utils.js'
import { addCards } from './boardModel.js'
import { boardKey, useMoveDeal } from './useBoard.js'

const STAGE_VARIANT = { won: 'success', lost: 'danger' }
const ORPHANS = 'orphans'
const PAGE = 20

const INSTRUCTIONS =
  'To pick up a deal, press space or enter. Use the left and right arrow keys to choose a stage. Press space or enter again to drop the deal in that stage, or escape to cancel.'

/**
 * Arrow left and right jump to the neighbouring column; the default 25 px steps would crawl across a 280 px column.
 * It remembers the column the last press chose (until `reset`, at the start of a drag): the card's own rectangle only
 * catches up after a render, so presses that reach the page together (a busy main thread queues them) would all start
 * from the same column and all but one would be lost.
 */
function createColumnKeys() {
  /** @type {number | null} */
  let chosen = null
  return {
    reset: () => {
      chosen = null
    },
    coordinates: (event, { context: { droppableRects, droppableContainers, collisionRect } }) => {
      if ((event.code !== 'ArrowRight' && event.code !== 'ArrowLeft') || !collisionRect) return undefined
      event.preventDefault()
      const columns = droppableContainers
        .getEnabled()
        .map((container) => ({ rect: droppableRects.get(container.id) }))
        .filter((c) => c.rect)
        .sort((a, b) => a.rect.left - b.rect.left)
      const centre = collisionRect.left + collisionRect.width / 2
      const here = chosen ?? columns.findIndex((c) => centre >= c.rect.left && centre <= c.rect.left + c.rect.width)
      const index = Math.min(columns.length - 1, Math.max(0, here + (event.code === 'ArrowRight' ? 1 : -1)))
      const next = columns[index]
      if (!next) return undefined
      chosen = index
      return { x: next.rect.left + (next.rect.width - collisionRect.width) / 2, y: next.rect.top + 8 }
    },
  }
}

// Pointer: the column under the pointer. Keyboard (no pointer): the column the lifted card overlaps most.
const detect = (args) => (args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args))

const totalsText = (totals) => totals.map((t) => formatCurrency(t.value, t.currency)).join(' · ')

/** What a card shows; also what follows the pointer in the drag overlay. */
function CardBody({ deal }) {
  return (
    <>
      <div className="font-medium text-text">{deal.title}</div>
      <div className="mt-1 flex items-center justify-between gap-2 text-muted">
        <span>{formatCurrency(deal.value, deal.currency)}</span>
        {deal.status !== 'open' && <Badge variant={STAGE_VARIANT[deal.status]}>{deal.status}</Badge>}
      </div>
      {deal.companyId?.name && <div className="mt-1 truncate text-xs text-muted">{deal.companyId.name}</div>}
    </>
  )
}

function Card({ deal, onOpen, canMove }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: deal._id,
    data: { stageKey: deal.stageKey },
    disabled: !canMove,
  })
  return (
    <li
      data-testid={`card-${deal._id}`}
      className={cn('rounded-md border border-border bg-surface p-3 text-sm shadow-sm', isDragging && 'opacity-40')}
    >
      {/* The drag handle is the card's body; the dialog has its own button, since a handle can't also be a link. */}
      <div
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        aria-label={`${deal.title}, ${formatCurrency(deal.value, deal.currency)}${canMove ? '' : ', only its owner can move it'}`}
        aria-disabled={canMove ? undefined : true}
        className={canMove ? 'cursor-grab touch-none active:cursor-grabbing' : undefined}
      >
        <CardBody deal={deal} />
      </div>
      <button
        type="button"
        onClick={() => onOpen(deal)}
        aria-label={`Open ${deal.title}`}
        className="mt-2 text-xs font-medium text-accent underline-offset-2 hover:underline focus-visible:underline"
      >
        Open
      </button>
    </li>
  )
}

function Column({ column, label, droppable, children, footer }) {
  const { setNodeRef, isOver } = useDroppable({ id: column.key, disabled: !droppable })
  return (
    <section
      ref={setNodeRef}
      aria-label={`${label}, ${column.count} ${column.count === 1 ? 'deal' : 'deals'}`}
      className={cn(
        'flex w-72 shrink-0 flex-col rounded-lg border border-border bg-bg/40',
        isOver && droppable && 'border-accent bg-accent/5',
      )}
    >
      <header className="border-b border-border px-3 py-2">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-text">{label}</h2>
          <span className="text-xs text-muted">{column.count}</span>
        </div>
        <div className="mt-0.5 min-h-4 text-xs text-muted">{totalsText(column.totals)}</div>
      </header>
      <ul className="flex min-h-24 flex-1 flex-col gap-2 p-2">{children}</ul>
      {footer}
    </section>
  )
}

/**
 * @param {{ board: import('./boardModel.js').Board, ownerId?: string, onOpen: (deal: unknown) => void, onNotice: (message: string) => void }} props
 */
export default function Board({ board, ownerId, onOpen, onNotice }) {
  const { user } = useSession()
  const queryClient = useQueryClient()
  const move = useMoveDeal({ onFailure: onNotice })
  const [dragging, setDragging] = useState(null)
  const [columnKeys] = useState(createColumnKeys)
  const [cursors, setCursors] = useState({}) // per stage: the cursor after the cards loaded so far
  const sensors = useSensors(
    // A few pixels before a drag starts, so a click is still a click.
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    // Instant scrolling: with the default smooth scroll a quick second arrow press is computed from a mid-scroll rect and
    // can skip or repeat a column (the CI flake, ~2% in 100 local runs).
    useSensor(KeyboardSensor, { coordinateGetter: columnKeys.coordinates, scrollBehavior: 'auto' }),
  )

  const labels = Object.fromEntries([...board.stages.map((s) => [s.key, s.label]), [ORPHANS, 'Unknown stage']])
  const titleOf = (id) =>
    [...board.stages, board.orphans].flatMap((c) => c.deals).find((d) => d._id === id)?.title ?? 'The deal'
  const announcements = {
    onDragStart: ({ active }) => `Picked up ${titleOf(active.id)}.`,
    onDragOver: ({ active, over }) =>
      over ? `${titleOf(active.id)} is over ${labels[over.id]}.` : `${titleOf(active.id)} is not over a stage.`,
    onDragEnd: ({ active, over }) =>
      over
        ? `Dropped ${titleOf(active.id)} in ${labels[over.id]}.`
        : `${titleOf(active.id)} was dropped outside any stage.`,
    onDragCancel: ({ active }) => `Cancelled. ${titleOf(active.id)} stays where it was.`,
  }

  const onDragEnd = ({ active, over }) => {
    setDragging(null)
    if (over && over.id !== active.data.current.stageKey) move.mutate({ id: active.id, stageKey: over.id })
  }

  const showMore = async (column) => {
    const params = {
      stageKey: column.key,
      sort: '-createdAt',
      limit: cursors[column.key] ? PAGE : column.deals.length + PAGE,
    }
    if (ownerId) params.ownerId = ownerId
    if (cursors[column.key]) params.cursor = cursors[column.key]
    const { data, meta } = (await api.get('/deals', { params })).data
    setCursors((c) => ({ ...c, [column.key]: meta?.nextCursor }))
    queryClient.setQueryData(boardKey(ownerId), (current) => (current ? addCards(current, column.key, data) : current))
  }

  const cardsOf = (column) =>
    column.deals.map((deal) => (
      <Card key={deal._id} deal={deal} onOpen={onOpen} canMove={canModifyRecord(user, deal)} />
    ))
  const more = (column) =>
    column.count > column.deals.length && (
      <div className="px-2 pb-2">
        <Button variant="secondary" size="sm" className="w-full" onClick={() => showMore(column)}>
          Show more ({column.count - column.deals.length})
        </Button>
      </div>
    )
  const dragged = dragging && [...board.stages, board.orphans].flatMap((c) => c.deals).find((d) => d._id === dragging)

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={detect}
      accessibility={{ announcements, screenReaderInstructions: { draggable: INSTRUCTIONS } }}
      onDragStart={({ active }) => {
        columnKeys.reset()
        setDragging(active.id)
      }}
      onDragEnd={onDragEnd}
      onDragCancel={() => setDragging(null)}
    >
      <div className="flex items-start gap-3 overflow-x-auto pb-3" data-testid="board">
        {board.stages.map((column) => (
          <Column key={column.key} column={column} label={column.label} droppable footer={more(column)}>
            {cardsOf(column)}
          </Column>
        ))}
        {board.orphans.count > 0 && (
          <Column
            column={{ ...board.orphans, key: ORPHANS }}
            label="Unknown stage"
            droppable={false}
            footer={more({ ...board.orphans, key: ORPHANS })}
          >
            {cardsOf(board.orphans)}
          </Column>
        )}
      </div>
      <DragOverlay>
        {dragged ? (
          <div className="cursor-grabbing rounded-md border border-border bg-surface p-3 text-sm shadow-lg">
            <CardBody deal={dragged} />
          </div>
        ) : null}
      </DragOverlay>
    </DndContext>
  )
}
