// The caller's saved conversations: open one, delete one (the page confirms first), page through older ones.
import { MessageSquarePlus, Trash2 } from 'lucide-react'

import { Button } from '../../components/ui/Button.jsx'
import { Skeleton } from '../../components/ui/Skeleton.jsx'
import { cn } from '../../lib/utils.js'

export function ThreadList({ query, activeId, onOpen, onDelete, onNew, newRef }) {
  const threads = query.data?.pages.flatMap((p) => p.data) ?? []
  return (
    <nav aria-label="Conversations" className="flex min-h-0 flex-1 flex-col gap-2">
      <Button ref={newRef} variant="secondary" onClick={onNew}>
        <MessageSquarePlus size={16} strokeWidth={1.75} aria-hidden="true" />
        New chat
      </Button>
      {query.isLoading && (
        <div className="flex flex-col gap-2" aria-hidden="true">
          <Skeleton className="h-9" />
          <Skeleton className="h-9" />
        </div>
      )}
      {query.isError && <p className="text-xs text-danger">Could not load your conversations.</p>}
      {!query.isLoading && !query.isError && threads.length === 0 && (
        <p className="px-1 text-xs text-muted">Your conversations will appear here.</p>
      )}
      <ul className="flex min-h-0 flex-1 flex-col gap-1 overflow-y-auto">
        {threads.map((t) => (
          <li key={t._id} className="flex items-center gap-1">
            <button
              type="button"
              aria-current={t._id === activeId ? 'true' : undefined}
              onClick={() => onOpen(t._id)}
              className={cn(
                'min-h-touch min-w-0 flex-1 truncate rounded-md px-3 text-left text-sm md:min-h-9',
                t._id === activeId ? 'bg-primary-50 font-medium text-primary' : 'hover:bg-text/5',
              )}
            >
              {t.title}
            </button>
            <Button
              variant="ghost"
              iconOnly
              aria-label={`Delete conversation "${t.title}"`}
              onClick={() => onDelete(t)}
            >
              <Trash2 size={15} strokeWidth={1.75} />
            </Button>
          </li>
        ))}
      </ul>
      {query.hasNextPage && (
        <Button variant="ghost" size="sm" loading={query.isFetchingNextPage} onClick={() => query.fetchNextPage()}>
          Show more
        </Button>
      )}
    </nav>
  )
}
