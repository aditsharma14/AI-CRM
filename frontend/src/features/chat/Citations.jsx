// The sources an answer rests on, as chips. Only record types the app can place get a chip, so a citation the server
// should have dropped is never shown. A record deleted since the answer shows as gone, not as a dead link.
import { Link } from 'react-router-dom'

import { cn } from '../../lib/utils.js'

// Where each type opens. A lead has a page of its own; a deal, contact or company opens its list with the record's own
// edit dialog already open (?open=<id>, hooks.js::useOpenFromUrl). A note has no page of its own.
const TARGETS = {
  lead: (id) => `/leads/${id}`,
  deal: (id) => `/deals?open=${id}`,
  contact: (id) => `/contacts?open=${id}`,
  company: (id) => `/companies?open=${id}`,
  note: () => null,
}

const chip =
  'inline-flex min-h-touch max-w-full items-center gap-1 rounded-full border px-3 py-1 text-xs md:min-h-7 md:px-2.5'

export function Citations({ citations }) {
  const known = (citations ?? []).filter((c) => Object.hasOwn(TARGETS, c.recordType) && c.recordId)
  if (known.length === 0) return null
  return (
    <ul aria-label="Sources" className="mt-3 flex flex-wrap gap-2">
      {known.map((c) => {
        const label = `[${c.n}] ${c.title}`
        const href = TARGETS[c.recordType](c.recordId)
        return (
          <li key={`${c.recordType}-${c.recordId}`} className="max-w-full">
            {c.gone ? (
              <span className={cn(chip, 'border-dashed border-border-strong text-muted')}>
                <span className="truncate line-through">{label}</span>
                <span className="shrink-0">record no longer exists</span>
              </span>
            ) : href ? (
              <Link to={href} className={cn(chip, 'border-border-strong bg-accent-50 text-text hover:bg-text/5')}>
                <span className="truncate">{label}</span>
              </Link>
            ) : (
              <span className={cn(chip, 'border-border-strong text-text')}>
                <span className="truncate">{label}</span>
              </span>
            )}
          </li>
        )
      })}
    </ul>
  )
}
