// An on/off switch: a button with role="switch" and aria-checked (Space or Enter toggles, as for any button).
import { useId } from 'react'

import { cn } from '../../lib/utils.js'
import { reportA11y } from './a11y.js'

export function Switch({ checked, onCheckedChange, label, disabled, className, id, ...props }) {
  const generated = useId()
  const switchId = id ?? generated
  if (!label && !props['aria-label'] && !props['aria-labelledby']) reportA11y('Switch: needs a label or aria-label.')
  return (
    <span className="inline-flex items-center gap-2">
      <button
        id={switchId}
        type="button"
        role="switch"
        aria-checked={Boolean(checked)}
        disabled={disabled}
        onClick={() => onCheckedChange?.(!checked)}
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border border-transparent transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50',
          checked ? 'bg-primary' : 'bg-border-strong',
          className,
        )}
        {...props}
      >
        <span
          aria-hidden="true"
          className={cn(
            'h-5 w-5 rounded-full bg-surface shadow-soft transition-transform duration-fast',
            checked ? 'translate-x-[1.375rem]' : 'translate-x-0.5',
          )}
        />
      </button>
      {label && (
        <label htmlFor={switchId} className="text-sm">
          {label}
        </label>
      )}
    </span>
  )
}
