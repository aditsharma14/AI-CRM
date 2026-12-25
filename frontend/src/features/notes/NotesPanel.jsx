// Embeddable note thread mounted inside any detail modal.
import { zodResolver } from '@hookform/resolvers/zod'
import { useForm } from 'react-hook-form'

import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { Loader } from '../../components/ui/Loader.jsx'
import { useCrudQuery, useMutationError } from '../../hooks.js'
import { formatDateTime } from '../../lib/utils.js'
import { noteSchema } from '../../schemas/crm.js'

export default function NotesPanel({ entityType, entityId }) {
  const form = useForm({ resolver: zodResolver(noteSchema), defaultValues: { body: '' } })
  const { errors } = form.formState
  const notes = useCrudQuery('notes')
  const { data, isLoading, isError, error, refetch } = notes.useList({ entityType, entityId, sort: '-createdAt' })
  const createNote = notes.useCreate()
  const createError = useMutationError(createNote)

  // The field is cleared only once the note is saved, so a failed add keeps what was typed.
  const submit = form.handleSubmit(({ body }) =>
    createNote.mutate({ entityType, entityId, body }, { onSuccess: () => form.reset({ body: '' }) }),
  )

  return (
    <div>
      <form onSubmit={submit} className="mb-4 flex items-start gap-2">
        <div className="min-w-0 flex-1 [&>div]:mb-0">
          <FormField error={errors.body}>
            <input
              placeholder="Add a note…"
              aria-label="New note"
              className={`${inputClasses(errors.body)} w-full`}
              {...form.register('body')}
            />
          </FormField>
        </div>
        <Button type="submit" disabled={createNote.isPending}>
          Add
        </Button>
      </form>
      <ErrorAlert message={createError.message} />

      {isLoading ? (
        <Loader className="h-4 w-4" />
      ) : isError ? (
        <ErrorAlert error={error} onRetry={refetch} />
      ) : data?.data.length ? (
        <ul className="flex flex-col gap-3">
          {data.data.map((note) => (
            <li key={note._id} className="rounded-md border border-border p-3 text-sm">
              <p>{note.body}</p>
              <p className="mt-1 text-xs text-muted">
                {note.authorId?.name ?? 'Someone'}
                {note.authorId?.removed ? ' (removed)' : ''} · {formatDateTime(note.createdAt)}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No notes yet.</p>
      )}
    </div>
  )
}
