// Debounced omnibox querying cross-entity global search.
// This component also IS the Ctrl+K command palette — AppLayout mounts one
// instance and opens it either from the header's search button or the
// keyboard shortcut, so there's exactly one search experience, not two.
import { useQuery } from '@tanstack/react-query'
import {
  ArrowRight,
  Building2,
  Calendar,
  Flame,
  Kanban,
  LayoutDashboard,
  ListChecks,
  Search,
  Settings,
  Users,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router-dom'

import { api } from '../api/client.js'
import { useDebounce } from '../hooks.js'

const QUICK_LINKS = [
  { label: 'Dashboard', to: '/', icon: LayoutDashboard },
  { label: 'Leads', to: '/leads', icon: Flame },
  { label: 'Contacts', to: '/contacts', icon: Users },
  { label: 'Companies', to: '/companies', icon: Building2 },
  { label: 'Pipeline', to: '/deals', icon: Kanban },
  { label: 'Tasks', to: '/tasks', icon: ListChecks },
  { label: 'Calendar', to: '/calendar', icon: Calendar },
  { label: 'Settings', to: '/settings', icon: Settings },
]

const RESULT_GROUPS = [
  { key: 'leads', label: 'Leads', icon: Flame, to: '/leads' },
  { key: 'contacts', label: 'Contacts', icon: Users, to: '/contacts' },
  { key: 'companies', label: 'Companies', icon: Building2, to: '/companies' },
  { key: 'deals', label: 'Deals', icon: Kanban, to: '/deals' },
]

export default function GlobalSearch({ isOpen, onClose }) {
  const [query, setQuery] = useState('')
  const debouncedQuery = useDebounce(query, 250)
  const inputRef = useRef(null)
  const navigate = useNavigate()
  const hasQuery = query.trim().length > 0

  // Clears the query on the way out, so the palette is always blank the
  // next time it opens. This runs from an event handler (a key press, a
  // click), not an effect — React's own docs recommend against calling
  // setState directly inside useEffect when a handler works just as well.
  // Memoized on onClose so the Escape listener below can depend on it.
  const handleClose = useCallback(() => {
    setQuery('')
    onClose()
  }, [onClose])

  // Focus moves into the palette when it opens and back to what opened it (the header button, or wherever Ctrl+K was
  // pressed) when it closes. Touching DOM focus IS a legitimate effect (not state), so it stays a useEffect.
  useEffect(() => {
    if (!isOpen) return
    const opener = document.activeElement
    const focusInput = setTimeout(() => inputRef.current?.focus(), 0)
    return () => {
      clearTimeout(focusInput)
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus()
    }
  }, [isOpen])

  // Tab stays inside the palette (aria-modal says the page behind is out of play). Radix would do this, but this
  // component is in the entry chunk, which must not import Radix (docs/frontend.md#two-chunks-one-rule).
  const keepTabInside = (e) => {
    if (e.key !== 'Tab') return
    const items = [...e.currentTarget.querySelectorAll('input, button:not(:disabled), [href]')]
    if (items.length === 0) return
    const first = items[0]
    const last = items[items.length - 1]
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault()
      last.focus()
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault()
      first.focus()
    }
  }

  useEffect(() => {
    if (!isOpen) return
    const onKeyDown = (e) => {
      if (e.key === 'Escape') handleClose()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
    // Re-subscribes when onClose changes, so Escape never calls a stale one.
  }, [isOpen, handleClose])

  // GET /api/v1/search does the work (and has its own tests); this just calls it.
  const { data, isFetching } = useQuery({
    queryKey: ['global-search', debouncedQuery],
    queryFn: async () => (await api.get('/search', { params: { q: debouncedQuery } })).data.data,
    enabled: isOpen && hasQuery,
  })

  const goTo = (path) => {
    navigate(path)
    handleClose()
  }

  const hasResults = RESULT_GROUPS.some((group) => (data?.[group.key]?.length ?? 0) > 0)

  return createPortal(
    <>
      {isOpen && (
        <div
          className="fixed inset-0 z-overlay flex items-start justify-center bg-black/40 p-3 pt-4 motion-safe:animate-fade-in sm:pt-24"
          onClick={handleClose}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={keepTabInside}
            className="motion-safe:animate-drop-in w-full max-w-lg overflow-hidden rounded-lg border border-border bg-surface shadow-soft"
          >
            <div className="flex items-center gap-2 border-b border-border px-4 py-1 md:py-3">
              <Search size={18} strokeWidth={1.75} className="text-muted" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search leads, contacts, companies, deals…"
                className="min-h-touch min-w-0 flex-1 bg-transparent text-md outline-none placeholder:text-muted md:min-h-0"
              />
              <kbd className="hidden rounded border border-border px-1.5 py-0.5 text-xs text-muted sm:block">Esc</kbd>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2">
              {!hasQuery &&
                QUICK_LINKS.map((link) => (
                  <button
                    key={link.to}
                    onClick={() => goTo(link.to)}
                    className="flex min-h-touch w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-text/5 md:min-h-0"
                  >
                    <link.icon size={18} strokeWidth={1.75} className="text-muted" />
                    {link.label}
                  </button>
                ))}

              {hasQuery && isFetching && <p className="px-3 py-6 text-center text-sm text-muted">Searching…</p>}

              {hasQuery && !isFetching && !hasResults && (
                <p className="px-3 py-6 text-center text-sm text-muted">No results for &quot;{query}&quot;</p>
              )}

              {hasQuery &&
                !isFetching &&
                RESULT_GROUPS.map((group) => {
                  const items = data?.[group.key] ?? []
                  if (items.length === 0) return null
                  return (
                    <div key={group.key} className="mb-2">
                      <p className="px-3 py-1 text-xs font-medium uppercase tracking-wide text-muted">{group.label}</p>
                      {items.map((item) => (
                        <button
                          key={item._id}
                          onClick={() => goTo(group.to)}
                          className="flex min-h-touch w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-text/5 md:min-h-0"
                        >
                          <group.icon size={18} strokeWidth={1.75} className="text-muted" />
                          <span className="flex-1 truncate">{item.name ?? item.title}</span>
                          <ArrowRight size={14} strokeWidth={1.75} className="text-muted" />
                        </button>
                      ))}
                    </div>
                  )
                })}
            </div>
          </div>
        </div>
      )}
    </>,
    document.body,
  )
}
