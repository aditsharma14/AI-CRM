// A native checkbox with an optional visible label (a plain <input type="checkbox">: keyboard and ARIA come free).
import { useId } from 'react'

import { cn } from '../../lib/utils.js'

export function Checkbox({ label, className, id, ...props }) {
  const generated = useId()
  const inputId = id ?? generated
  return (
    <span className="inline-flex items-center gap-2">
      <input
        id={inputId}
        type="checkbox"
        className={cn('h-4 w-4 shrink-0 rounded border-border-strong accent-primary', className)}
        {...props}
      />
      {label && (
        <label htmlFor={inputId} className="text-sm">
          {label}
        </label>
      )}
    </span>
  )
}
