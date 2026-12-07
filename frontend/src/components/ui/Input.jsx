// Text input. Pair it with FormField for the label and message; `invalid` sets the error look and aria-invalid.
import { fieldClasses } from './field-classes.js'

export function Input({ invalid, className, ...props }) {
  return (
    <input aria-invalid={invalid || props['aria-invalid']} className={fieldClasses(invalid, className)} {...props} />
  )
}
