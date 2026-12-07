// "Nothing here": a title, one line of help and, ideally, the first action to take.
import { cn } from '../../lib/utils.js'

export function EmptyState({ icon: Icon, title, description, action, className }) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong p-10 text-center',
        className,
      )}
    >
      {Icon && <Icon size={28} strokeWidth={1.5} aria-hidden="true" className="text-muted" />}
      <p className="font-serif text-base font-semibold">{title}</p>
      {description && <p className="max-w-sm text-sm text-muted">{description}</p>}
      {action}
    </div>
  )
}
