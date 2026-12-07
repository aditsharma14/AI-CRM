// Multi-line text input, styled like Input.
import { fieldClasses } from './field-classes.js'

export function Textarea({ invalid, rows = 3, className, ...props }) {
  return (
    <textarea
      rows={rows}
      aria-invalid={invalid || props['aria-invalid']}
      className={fieldClasses(invalid, className)}
      {...props}
    />
  )
}
