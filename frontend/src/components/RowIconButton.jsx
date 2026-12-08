// The small icon button at the end of a Settings row (remove a member, delete a team or a template). 44 px square below
// md; from md up it is the 32 px it always was. The negative margin keeps the row's height from growing with it.
import { cn } from '../lib/utils.js'

export function RowIconButton({ label, className, children, ...props }) {
  return (
    <button
      type="button"
      aria-label={label}
      className={cn(
        '-m-2 inline-flex h-touch w-touch shrink-0 items-center justify-center rounded-md text-muted hover:text-danger md:h-8 md:w-8',
        className,
      )}
      {...props}
    >
      {children}
    </button>
  )
}
