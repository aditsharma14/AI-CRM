// Pickers for the people and records a form points at: a member (owner, assignee), a company, contacts. Each is the
// Combobox: type to search, arrow keys and Enter to choose, Escape to close. Companies and contacts are searched on the
// server as the user types (the first page of them is not all of them).
import { useQuery } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Controller } from 'react-hook-form'

import { api } from '../api/client.js'
import { useSession } from '../context/useSession.js'
import { useDebounce } from '../hooks.js'
import { canAssignOwner } from '../lib/constants.js'
import { idOf, useMembers } from '../pickerData.js'
import { Combobox } from './ui/Combobox.jsx'

/**
 * Who owns the record. Managers and above choose; a member sees the name as text, because the API keeps a member's records
 * their own (`canChoose` false). `value` is a member id.
 */
export function MemberPicker({ id, value, onChange, canChoose = true, label = 'Owner' }) {
  const { data: members = [] } = useMembers()
  const options = useMemo(() => members.map((m) => ({ value: String(m._id), label: m.name })), [members])
  const current = options.find((o) => o.value === idOf(value))
  if (!canChoose)
    return (
      <p id={id} className="py-2 text-sm">
        {current?.label ?? '—'}
      </p>
    )
  return (
    <Combobox
      id={id}
      aria-label={label}
      options={options}
      value={idOf(value)}
      onChange={onChange}
      placeholder="Choose a member"
    />
  )
}

/**
 * Searches a resource by name on the server. `value` is an id (or a populated record); `selectedLabel` names it before it is
 * in the results. A blank choice, "None", clears it when `allowNone`.
 */
export function RecordPicker({
  resource,
  id,
  value,
  selectedLabel,
  onChange,
  allowNone = true,
  noneLabel = 'None',
  label,
}) {
  const [text, setText] = useState('')
  const q = useDebounce(text, 250)
  const { data = [] } = useQuery({
    queryKey: [resource, 'picker', q],
    queryFn: async () => (await api.get(`/${resource}`, { params: { q: q || undefined, limit: 20 } })).data.data,
    staleTime: 15_000,
  })
  const options = useMemo(
    () => [
      ...(allowNone ? [{ value: '', label: noneLabel }] : []),
      ...data.map((r) => ({ value: String(r._id), label: r.name })),
    ],
    [data, allowNone, noneLabel],
  )
  const chosen = idOf(value)
  return (
    <Combobox
      id={id}
      aria-label={label}
      options={options}
      value={chosen}
      selectedLabel={selectedLabel ?? (value && typeof value === 'object' ? value.name : undefined)}
      onQueryChange={setText}
      onChange={onChange}
      placeholder={`Search ${resource}…`}
    />
  )
}

/** Several contacts: the chosen ones as removable chips, and a search to add another. `value` is [{ _id, name }] or ids. */
export function ContactsPicker({ id, value = [], onChange, names = {} }) {
  const [added, setAdded] = useState({})
  const chosen = value.map((c) => ({
    _id: idOf(c),
    name: typeof c === 'object' ? c.name : (added[c] ?? names[c] ?? 'Contact'),
  }))
  const add = (contactId, option) => {
    if (!contactId || chosen.some((c) => c._id === contactId)) return
    setAdded((known) => ({ ...known, [contactId]: option?.label }))
    onChange([...value, contactId])
  }
  return (
    <div>
      {chosen.length > 0 && (
        <ul className="mb-2 flex flex-wrap gap-2" aria-label="Chosen contacts">
          {chosen.map((c) => (
            <li
              key={c._id}
              className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-sm"
            >
              {c.name}
              <button
                type="button"
                aria-label={`Remove ${c.name}`}
                className="inline-flex min-h-touch min-w-touch items-center justify-center md:min-h-0 md:min-w-0"
                onClick={() => onChange(value.filter((v) => idOf(v) !== c._id))}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <RecordPicker resource="contacts" id={id} label="Add a contact" value="" onChange={add} allowNone={false} />
    </div>
  )
}

/** The owner (or assignee, `name="assigneeId"`) field of a react-hook-form form: a picker for managers, the name for a member. */
export function OwnerField({ control, id, name = 'ownerId', label = 'Owner' }) {
  const { user } = useSession()
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <MemberPicker
          id={id}
          label={label}
          value={field.value}
          onChange={field.onChange}
          canChoose={canAssignOwner(user)}
        />
      )}
    />
  )
}

/** A company (or contact, deal) field of a react-hook-form form, searched on the server; `selectedLabel` names the saved one. */
export function RecordField({ control, id, name = 'companyId', resource = 'companies', label, selectedLabel }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <RecordPicker
          resource={resource}
          id={id}
          label={label}
          value={field.value}
          selectedLabel={selectedLabel}
          onChange={field.onChange}
        />
      )}
    />
  )
}

/** The contacts of a deal as a react-hook-form field: a list of ids, shown by name. */
export function ContactsField({ control, id, name = 'contactIds', names }) {
  return (
    <Controller
      control={control}
      name={name}
      render={({ field }) => (
        <ContactsPicker id={id} value={field.value ?? []} onChange={field.onChange} names={names} />
      )}
    />
  )
}
