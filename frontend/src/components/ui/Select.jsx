// A native <select> with the shared field look: the platform's own picker is the best one on a phone, and costs no bytes.
import { ChevronDown } from 'lucide-react'

import { fieldClasses } from './field-classes.js'

export function Select({ invalid, children, ...props }) {
  return (
    <div className="relative">
      <select
        aria-invalid={invalid || props['aria-invalid']}
        className={fieldClasses(invalid, 'appearance-none pr-9')}
        {...props}
      >
        {children}
      </select>
      <ChevronDown
        size={16}
        strokeWidth={1.75}
        aria-hidden="true"
        className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted"
      />
    </div>
  )
}
