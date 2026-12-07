// Loading placeholders: one bar, and a page-shaped set of them while a lazy page's chunk loads.
import { cn } from '../../lib/utils.js'

export function Skeleton({ className }) {
  return <div aria-hidden="true" className={cn('rounded-md bg-border motion-safe:animate-pulse', className)} />
}

export function PageSkeleton() {
  return (
    <div role="status" aria-label="Loading page" className="space-y-4">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-9 w-full max-w-md" />
      <div className="space-y-2 pt-2">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <Skeleton key={i} className="h-10 w-full" />
        ))}
      </div>
    </div>
  )
}
