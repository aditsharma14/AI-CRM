// A small status pill. Tints are 10% of the role color; tokens.test.js checks their text contrast.
import { cn } from '../../lib/utils.js'

const VARIANTS = {
  default: 'bg-black/5 text-text dark:bg-white/10',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-danger/10 text-danger',
}

export function Badge({ variant = 'default', className, children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium uppercase tracking-wide',
        VARIANTS[variant],
        className,
      )}
    >
      {children}
    </span>
  )
}
