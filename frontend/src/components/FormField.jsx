// Input wrapper with label, error and help text.
import { cloneElement, isValidElement, useId } from 'react'

/**
 * Wires its one input to the label (an id is generated if neither `htmlFor` nor the input has one) and to the
 * error or hint below it, through aria-invalid and aria-describedby, so screen readers read the message.
 */
export function FormField({ label, htmlFor, error, hint, children }) {
  const generatedId = useId()
  const id = htmlFor ?? (isValidElement(children) ? children.props.id : undefined) ?? generatedId
  const messageId = `${id}-message`
  const message = error?.message ?? hint
  const control = isValidElement(children)
    ? cloneElement(children, {
        id,
        'aria-invalid': error ? true : undefined,
        'aria-describedby': message ? messageId : undefined,
      })
    : children

  return (
    <div className="mb-4">
      {label && (
        <label htmlFor={id} className="mb-1 block text-sm font-medium">
          {label}
        </label>
      )}
      {control}
      {error ? (
        <p id={messageId} className="mt-1 text-xs text-danger">
          {error.message}
        </p>
      ) : (
        hint && (
          <p id={messageId} className="mt-1 text-xs text-muted">
            {hint}
          </p>
        )
      )}
    </div>
  )
}
