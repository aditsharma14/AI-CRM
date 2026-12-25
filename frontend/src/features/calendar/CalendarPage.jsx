// Month grid over Activity resources of type=event.
import { zodResolver } from '@hookform/resolvers/zod'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useMemo, useState } from 'react'
import { useForm } from 'react-hook-form'

import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { OwnerField } from '../../components/pickers.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { useSession } from '../../context/useSession.js'
import { useCrudQuery, useDisclosure, useMutationError } from '../../hooks.js'
import { canModifyRecord } from '../../lib/constants.js'
import { cn } from '../../lib/utils.js'
import { idOf } from '../../pickerData.js'
import { eventSchema } from '../../schemas/activities.js'
import { useEditConflict } from '../../useEditConflict.js'

const WEEKDAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

// Local YYYY-MM-DD — deliberately not toISOString(), which converts to UTC
// and can shift a date across midnight for anyone not in UTC.
const dateKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/** The 42 (6×7) day cells a month grid needs, starting on the Sunday on/before the 1st. */
function buildMonthGrid(monthDate) {
  const firstOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1)
  const gridStart = new Date(firstOfMonth)
  gridStart.setDate(1 - firstOfMonth.getDay())
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart)
    d.setDate(gridStart.getDate() + i)
    return d
  })
}

// <input type="datetime-local"> needs "YYYY-MM-DDTHH:mm" in local time.
const toDateTimeLocal = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default function CalendarPage() {
  const [month, setMonth] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 1))
  const [editing, setEditing] = useState(null)
  const edit = useEditConflict({ editing, setEditing })
  const confirmDelete = useDisclosure()
  const { user, can } = useSession()
  // Events belong to their assignee: members can only change their own.
  const readOnly = Boolean(editing?._id) && !canModifyRecord(user, editing, 'assigneeId')

  const days = useMemo(() => buildMonthGrid(month), [month])
  const rangeStart = days[0]
  const rangeEnd = days[days.length - 1]

  const activities = useCrudQuery('activities')
  const { data, isLoading, isError, error, refetch } = activities.useList({
    type: 'event',
    limit: 100,
    dateFrom: rangeStart.toISOString(),
    dateTo: rangeEnd.toISOString(),
  })
  const createEvent = activities.useCreate()
  const updateEvent = activities.useUpdate()
  const removeEvent = activities.useRemove()
  // Save fails inside the open dialog; delete closes it first, so its error shows on the page.
  const dialogError = useMutationError(createEvent, updateEvent)
  const deleteError = useMutationError(removeEvent)

  const eventsByDay = useMemo(() => {
    const map = new Map()
    for (const event of data?.data ?? []) {
      const key = dateKey(new Date(event.startAt))
      if (!map.has(key)) map.set(key, [])
      map.get(key).push(event)
    }
    return map
  }, [data])

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(eventSchema) })

  const clearErrors = () => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
  }
  const openCreate = (day) => {
    clearErrors()
    const defaultStart = new Date(day)
    defaultStart.setHours(9, 0, 0, 0)
    reset({
      title: '',
      description: '',
      startAt: toDateTimeLocal(defaultStart.toISOString()),
      endAt: '',
      assigneeId: user?.id ?? '',
    })
    setEditing({})
  }
  const openEdit = (event) => {
    clearErrors()
    reset({
      ...event,
      startAt: toDateTimeLocal(event.startAt),
      endAt: toDateTimeLocal(event.endAt),
      assigneeId: idOf(event.assigneeId),
    })
    setEditing(event)
  }
  const close = () => setEditing(null)

  const onSubmit = async (values) => {
    // The API takes ISO dates. An edit sends only the fields the user changed, with the updatedAt they saw: a stale
    // save is a 409, never an overwrite.
    const wire = {
      title: values.title,
      description: values.description,
      startAt: new Date(values.startAt).toISOString(),
      // A blank end is sent as '': in an edit that clears it (undefined would drop the key and the old end would stay).
      endAt: values.endAt ? new Date(values.endAt).toISOString() : '',
    }
    const changes = editing?._id
      ? Object.fromEntries(
          Object.entries(wire).filter(([field, value]) => dirtyFields[field] && value !== (editing[field] ?? '')),
        )
      : { type: 'event', ...wire }
    try {
      if (editing?._id) {
        if (Object.keys(changes).length > 0)
          await updateEvent.mutateAsync({ id: editing._id, ...changes, ifUpdatedAt: editing.updatedAt })
      } else await createEvent.mutateAsync(changes)
      close()
    } catch (err) {
      edit.noteFailure(err, changes)
    }
  }

  const today = dateKey(new Date())

  return (
    <div>
      <PageHeader
        title="Calendar"
        actions={
          <>
            <Button
              variant="secondary"
              iconOnly
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
              aria-label="Previous month"
            >
              <ChevronLeft size={16} strokeWidth={1.75} />
            </Button>
            <span className="min-w-[8.75rem] text-center text-sm font-medium">
              {month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </span>
            <Button
              variant="secondary"
              iconOnly
              onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
              aria-label="Next month"
            >
              <ChevronRight size={16} strokeWidth={1.75} />
            </Button>
          </>
        }
      />

      {/* An empty grid would read as "nothing scheduled". */}
      {isError && <ErrorAlert error={error} onRetry={refetch} />}
      {!editing && <ErrorAlert message={deleteError.message} />}

      <div className={cn('rounded-lg border border-border', isLoading && 'opacity-50')}>
        <div className="grid grid-cols-[repeat(7,minmax(0,1fr))] border-b border-border">
          {WEEKDAY_LABELS.map((label) => (
            <div
              key={label}
              className="p-1 text-center text-[10px] font-medium uppercase tracking-wide text-muted sm:p-2 sm:text-xs"
            >
              {label}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-[repeat(7,minmax(0,1fr))]">
          {days.map((day, i) => {
            const key = dateKey(day)
            const dayEvents = eventsByDay.get(key) ?? []
            const isCurrentMonth = day.getMonth() === month.getMonth()
            return (
              <button
                key={key}
                type="button"
                onClick={() => openCreate(day)}
                className={cn(
                  'flex min-h-16 min-w-0 flex-col items-start gap-1 border-b border-r border-border p-1 text-left align-top sm:min-h-24 sm:p-2',
                  i % 7 === 6 && 'border-r-0',
                  !isCurrentMonth && 'bg-text/[0.02]',
                  'hover:bg-text/[0.02]',
                )}
              >
                <span
                  className={cn(
                    'flex h-6 w-6 items-center justify-center rounded-full text-xs',
                    key === today
                      ? 'bg-primary font-semibold text-primary-fg'
                      : isCurrentMonth
                        ? 'text-text'
                        : 'text-muted',
                  )}
                >
                  {day.getDate()}
                </span>
                <div className="flex w-full min-w-0 flex-col gap-0.5">
                  {dayEvents.slice(0, 3).map((event) => (
                    <span
                      key={event._id}
                      onClick={(e) => {
                        e.stopPropagation()
                        openEdit(event)
                      }}
                      className="truncate rounded bg-primary-50 px-1 py-0.5 text-[10px] text-primary sm:px-1.5 sm:text-xs"
                    >
                      {event.title}
                    </span>
                  ))}
                  {dayEvents.length > 3 && <span className="text-xs text-muted">+{dayEvents.length - 3} more</span>}
                </div>
              </button>
            )
          })}
        </div>
      </div>

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit event' : 'New event'}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            {editing?._id && can('crm', 'delete') && (
              <Button variant="danger" onClick={confirmDelete.open}>
                Delete
              </Button>
            )}
            <Button
              type="submit"
              form="event-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the assignee can edit this event' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="activities"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="event-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Title" error={errors.title}>
            <input className={inputClasses(errors.title)} {...register('title')} />
          </FormField>
          <FormField label="Starts" error={errors.startAt}>
            <input type="datetime-local" className={inputClasses(errors.startAt)} {...register('startAt')} />
          </FormField>
          <FormField label="Ends" hint="Optional" error={errors.endAt}>
            <input type="datetime-local" className={inputClasses(errors.endAt)} {...register('endAt')} />
          </FormField>
          <FormField label="Assignee" htmlFor="event-assignee">
            <OwnerField control={control} id="event-assignee" name="assigneeId" label="Assignee" />
          </FormField>
          <FormField label="Description">
            <textarea rows={3} className={inputClasses(false)} {...register('description')} />
          </FormField>
        </form>
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeEvent.mutate(editing._id)
          close()
        }}
        title="Delete this event?"
        description={`This will permanently remove "${editing?.title}".`}
        confirmLabel="Delete"
      />
    </div>
  )
}
