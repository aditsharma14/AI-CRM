// Skeleton: a pulsing placeholder block, and the page-sized one the shell shows while a page chunk loads.
import { PageSkeleton, Skeleton } from './Skeleton.jsx'

export default { title: 'ui/Skeleton' }

export const Blocks = () => (
  <div className="flex max-w-sm flex-col gap-2">
    <Skeleton className="h-4 w-3/4" />
    <Skeleton className="h-4 w-full" />
    <Skeleton className="h-10 w-full" />
  </div>
)

export const Page = () => <PageSkeleton />
