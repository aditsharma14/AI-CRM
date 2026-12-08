// The one input look (Input, Textarea, Select, Combobox, FormField's inputClasses), so a form field is the same everywhere.
import { cn } from '../../lib/utils.js'

/** Border uses border-strong (3:1 against the surface, a non-text contrast rule); the focus ring is the global one. */
export function fieldClasses(invalid, extra) {
  return cn(
    'min-h-touch w-full rounded-md border bg-surface px-3 py-2 text-base md:min-h-0 text-text placeholder:text-muted disabled:cursor-not-allowed disabled:opacity-60',
    'focus-visible:border-ring focus-visible:outline-2 focus-visible:outline-offset-0',
    invalid ? 'border-danger' : 'border-border-strong',
    extra,
  )
}
