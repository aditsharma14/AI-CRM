// A small spinning indicator that announces itself as "Loading".
import { cn } from '../../lib/utils.js'

export function Loader({ className }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      className={cn(
        'inline-block h-4 w-4 animate-spin rounded-full border-2 border-current border-t-transparent',
        className,
      )}
    />
  )
}
