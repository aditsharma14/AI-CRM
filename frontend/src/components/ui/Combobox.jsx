// A searchable pick-one list: Radix Popover for the floating panel, our own ARIA combobox pattern for the rest.
// Focus stays in the input; the highlighted option is named by aria-activedescendant. Keys: ArrowDown/Up move
// (and open), Home/End jump, Enter chooses, Escape closes.
import * as Popover from '@radix-ui/react-popover'
import { ChevronDown } from 'lucide-react'
import { useId, useMemo, useState } from 'react'

import { cn } from '../../lib/utils.js'
import { reportA11y } from './a11y.js'
import { fieldClasses } from './field-classes.js'

/**
 * `options`: [{ value, label }]. Controlled: `value` (an option's value or ''), `onChange(value)`.
 * Server-side search: pass `onQueryChange(text)` (called as the user types) and the options for that text; the list is then
 * shown as given, not filtered here. `selectedLabel` names the chosen value when it is not among the options shown.
 */
export function Combobox({
  options,
  value,
  onChange,
  placeholder,
  emptyText = 'No matches',
  onQueryChange,
  selectedLabel,
  invalid,
  className,
  ...props
}) {
  const listId = useId()
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState(null) // null: show the chosen label; a string: the user is typing
  const [active, setActive] = useState(0)
  if (!props['aria-label'] && !props['aria-labelledby'] && !props.id)
    reportA11y('Combobox: needs a label, aria-label or id.')

  const selected = options.find((o) => o.value === value)
  const text = query ?? selected?.label ?? (value ? (selectedLabel ?? '') : '')
  const shown = useMemo(
    () =>
      query && !onQueryChange ? options.filter((o) => o.label.toLowerCase().includes(query.toLowerCase())) : options,
    [options, query, onQueryChange],
  )
  const activeIndex = Math.min(active, Math.max(shown.length - 1, 0))
  const optionId = (i) => `${listId}-opt-${i}`

  const choose = (option) => {
    onChange(option.value, option)
    setQuery(null)
    onQueryChange?.('')
    setOpen(false)
  }

  const onKeyDown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (!open) return setOpen(true)
      const step = e.key === 'ArrowDown' ? 1 : -1
      setActive((activeIndex + step + shown.length) % Math.max(shown.length, 1))
    } else if (e.key === 'Home' && open) {
      e.preventDefault()
      setActive(0)
    } else if (e.key === 'End' && open) {
      e.preventDefault()
      setActive(shown.length - 1)
    } else if (e.key === 'Enter' && open && shown[activeIndex]) {
      e.preventDefault()
      choose(shown[activeIndex])
    } else if (e.key === 'Escape' && open) {
      e.preventDefault()
      e.stopPropagation() // closes the list, not a dialog around it
      setQuery(null)
      setOpen(false)
    }
  }

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor asChild>
        <div className="relative">
          <input
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={open && shown[activeIndex] ? optionId(activeIndex) : undefined}
            aria-invalid={invalid || undefined}
            autoComplete="off"
            placeholder={placeholder}
            value={text}
            onChange={(e) => {
              setQuery(e.target.value)
              onQueryChange?.(e.target.value)
              setActive(0)
              setOpen(true)
            }}
            onKeyDown={onKeyDown}
            onFocus={() => setOpen(true)}
            onClick={() => setOpen(true)}
            onBlur={() => {
              setQuery(null)
              onQueryChange?.('')
              setOpen(false)
            }}
            className={fieldClasses(invalid, cn('pr-9', className))}
            {...props}
          />
          <ChevronDown
            size={16}
            strokeWidth={1.75}
            aria-hidden="true"
            className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-muted"
          />
        </div>
      </Popover.Anchor>
      <Popover.Portal>
        <Popover.Content
          align="start"
          sideOffset={4}
          // Keep focus in the input while the list is open.
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onInteractOutside={(e) =>
            e.target instanceof Element && e.target.closest('[role="combobox"]') && e.preventDefault()
          }
          className="z-popover max-h-60 w-[var(--radix-popover-trigger-width)] overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-overlay"
        >
          <ul role="listbox" id={listId} className="outline-none">
            {shown.length === 0 && <li className="px-3 py-2 text-sm text-muted">{emptyText}</li>}
            {shown.map((option, i) => (
              <li
                key={option.value}
                id={optionId(i)}
                role="option"
                aria-selected={option.value === value}
                // mousedown, not click: the input's blur would close the list before a click lands.
                onMouseDown={(e) => {
                  e.preventDefault()
                  choose(option)
                }}
                className={cn(
                  'flex min-h-touch cursor-pointer items-center rounded-md px-3 py-2 text-sm md:min-h-0',
                  i === activeIndex && 'bg-text/5',
                  option.value === value && 'font-medium',
                )}
              >
                {option.label}
              </li>
            ))}
          </ul>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}
