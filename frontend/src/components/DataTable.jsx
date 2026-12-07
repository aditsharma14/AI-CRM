// Generic sortable, paginated, entity-agnostic table. From md up it is a table (sticky header and first column);
// below md each row is a card: the primary field, two or three key fields and a menu of actions.
import { MoreHorizontal } from 'lucide-react'

import { useMediaQuery } from '../lib/useMediaQuery.js'
import { cn } from '../lib/utils.js'
import { Button } from './ui/Button.jsx'
import { DropdownMenu } from './ui/DropdownMenu.jsx'
import { EmptyState } from './ui/EmptyState.jsx'
import { Select } from './ui/Select.jsx'
import { Skeleton } from './ui/Skeleton.jsx'

const SKELETON_ROWS = 5
const MAX_CARD_FIELDS = 3

/**
 * columns: [{ key, header, render?(row), sortable?, primary?, mobile? }]
 *   On a phone a column with no `header` is the card's leading control (a checkbox), `primary` (default: the first
 *   other column) is its title, and `mobile: true` columns are its key fields (default: the next three; `mobile: false`
 *   leaves one out).
 * meta: { page, limit, total, hasMore } from the API envelope, for page-numbered lists
 * cursorPager: { page, hasPrev, hasMore, onPrev, onNext } for cursor lists (leads, deals): no total, Prev/Next only
 * rowActions(row): [{ label, onSelect, icon?, danger?, disabled? }] for a card's menu. Without it, a table that has
 *   `onRowClick` gets one item, `rowActionLabel` (default "Open"), so a card is reachable from the keyboard.
 * emptyAction: a node (the first thing to do) under the empty message.
 */
export function DataTable({
  columns,
  rows = [],
  isLoading,
  isError,
  emptyTitle = 'Nothing here yet',
  emptyDescription,
  emptyAction,
  onRowClick,
  rowActions,
  rowActionLabel = 'Open',
  meta,
  onPageChange,
  cursorPager,
  sort,
  onSortChange,
}) {
  const isWide = useMediaQuery('(min-width: 768px)', true)

  if (isLoading) return <LoadingRows columns={columns} isWide={isWide} />

  if (isError) {
    return <EmptyState title="Couldn't load this list" description="Please try again." />
  }

  if (rows.length === 0) {
    return <EmptyState title={emptyTitle} description={emptyDescription} action={emptyAction} />
  }

  return (
    <div className="rounded-lg border border-border">
      {isWide ? (
        <WideTable columns={columns} rows={rows} onRowClick={onRowClick} sort={sort} onSortChange={onSortChange} />
      ) : (
        <CardList
          columns={columns}
          rows={rows}
          onRowClick={onRowClick}
          rowActions={rowActions}
          rowActionLabel={rowActionLabel}
          sort={sort}
          onSortChange={onSortChange}
        />
      )}

      {cursorPager && (
        <Pager label={`page ${cursorPager.page}`}>
          <Button variant="secondary" disabled={!cursorPager.hasPrev} onClick={cursorPager.onPrev}>
            Prev
          </Button>
          <Button variant="secondary" disabled={!cursorPager.hasMore} onClick={cursorPager.onNext}>
            Next
          </Button>
        </Pager>
      )}
      {meta && !cursorPager && (
        <Pager label={`${meta.total} total · page ${meta.page} of ${Math.max(1, Math.ceil(meta.total / meta.limit))}`}>
          <Button variant="secondary" disabled={meta.page <= 1} onClick={() => onPageChange(meta.page - 1)}>
            Prev
          </Button>
          <Button variant="secondary" disabled={!meta.hasMore} onClick={() => onPageChange(meta.page + 1)}>
            Next
          </Button>
        </Pager>
      )}
    </div>
  )
}

function Pager({ label, children }) {
  return (
    <div className="flex items-center justify-between gap-2 border-t border-border px-4 py-2 text-xs text-muted">
      <span>{label}</span>
      <div className="flex gap-2">{children}</div>
    </div>
  )
}

/** Placeholder rows while the first page loads: the table's own shape, or cards. One status for assistive tech. */
function LoadingRows({ columns, isWide }) {
  return (
    <div role="status" aria-label="Loading" className="rounded-lg border border-border">
      {Array.from({ length: SKELETON_ROWS }, (_, i) => (
        <div
          key={i}
          className={cn(
            'flex items-center gap-4 border-b border-border p-4 last:border-0',
            !isWide && 'flex-col items-start',
          )}
        >
          {isWide ? (
            columns.map((col) => <Skeleton key={col.key} className="h-4 flex-1" />)
          ) : (
            <>
              <Skeleton className="h-4 w-2/3" />
              <Skeleton className="h-3 w-full" />
            </>
          )}
        </div>
      ))}
    </div>
  )
}

function WideTable({ columns, rows, onRowClick, sort, onSortChange }) {
  return (
    // Scrolls inside its own box (both ways), so the page never widens and the header can stay put above long lists.
    <div className="max-h-[calc(100vh-16rem)] overflow-auto rounded-t-lg">
      <table className="w-full min-w-[560px] text-sm">
        <thead className="sticky top-0 z-sticky bg-surface">
          <tr className="border-b border-border">
            {columns.map((col, i) => (
              <th
                key={col.key}
                className={cn(
                  'px-4 py-2 text-left font-medium text-muted',
                  i === 0 && 'sticky left-0 z-sticky bg-surface',
                )}
              >
                {onSortChange && col.sortable ? (
                  <button
                    type="button"
                    onClick={() => onSortChange(col.key)}
                    className="flex items-center gap-1 hover:text-text"
                  >
                    {col.header}
                    {sort?.field === col.key && <span>{sort.direction === 'desc' ? '↓' : '↑'}</span>}
                  </button>
                ) : (
                  col.header
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr
              key={row._id ?? row.id}
              onClick={() => onRowClick?.(row)}
              className={cn('group border-b border-border last:border-0', onRowClick && 'cursor-pointer')}
            >
              {columns.map((col, i) => (
                <td
                  key={col.key}
                  className={cn(
                    'px-4 py-2.5',
                    // An opaque background, or the cells scrolling under it would show through.
                    i === 0 && 'sticky left-0 bg-surface group-hover:bg-background',
                    i !== 0 && onRowClick && 'group-hover:bg-black/[0.03] dark:group-hover:bg-white/[0.04]',
                  )}
                >
                  {col.render ? col.render(row) : (row[col.key] ?? '—')}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** Which columns play which part on a card. */
function cardLayout(columns) {
  const lead = columns.find((c) => !c.header)
  const named = columns.filter((c) => c.header)
  const primary = named.find((c) => c.primary) ?? named[0]
  const rest = named.filter((c) => c !== primary && c.mobile !== false)
  const flagged = rest.filter((c) => c.mobile === true)
  return { lead, primary, fields: (flagged.length ? flagged : rest).slice(0, MAX_CARD_FIELDS) }
}

const show = (col, row) => (col.render ? col.render(row) : (row[col.key] ?? '—'))

function CardList({ columns, rows, onRowClick, rowActions, rowActionLabel, sort, onSortChange }) {
  const { lead, primary, fields } = cardLayout(columns)
  const sortable = columns.filter((c) => c.sortable)

  return (
    <div className="p-2">
      {onSortChange && sortable.length > 0 && (
        <div className="mb-2 flex items-center gap-2 px-1">
          <label htmlFor="card-sort" className="text-xs text-muted">
            Sort by
          </label>
          <Select
            id="card-sort"
            value={sort?.field ?? ''}
            onChange={(e) => onSortChange(e.target.value)}
            className="py-1"
          >
            {!sort?.field && <option value="">Default</option>}
            {sortable.map((c) => (
              <option key={c.key} value={c.key}>
                {c.header}
              </option>
            ))}
          </Select>
        </div>
      )}
      <ul className="space-y-2">
        {rows.map((row) => {
          const title = primary ? String(row[primary.key] ?? 'row') : 'row'
          const items =
            rowActions?.(row) ?? (onRowClick ? [{ label: rowActionLabel, onSelect: () => onRowClick(row) }] : [])
          return (
            <li
              key={row._id ?? row.id}
              onClick={() => onRowClick?.(row)}
              className={cn('rounded-lg border border-border bg-card p-3', onRowClick && 'cursor-pointer')}
            >
              <div className="flex items-start gap-3">
                {lead && <div className="pt-0.5">{show(lead, row)}</div>}
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{primary ? show(primary, row) : '—'}</div>
                  {fields.length > 0 && (
                    <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-sm">
                      {fields.map((col) => (
                        <div key={col.key} className="min-w-0">
                          <dt className="text-xs text-muted">{col.header}</dt>
                          <dd className="truncate">{show(col, row)}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </div>
                {items.length > 0 && (
                  // The menu is its own control: tapping it must not also open the row.
                  <div onClick={(e) => e.stopPropagation()} className="-mr-1 -mt-1">
                    <DropdownMenu
                      trigger={
                        <Button variant="ghost" iconOnly aria-label={`Actions for ${title}`}>
                          <MoreHorizontal size={18} strokeWidth={1.75} />
                        </Button>
                      }
                      items={items}
                    />
                  </div>
                )}
              </div>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
