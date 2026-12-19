// Settings → Integrations: webhook endpoints (add, pause, rotate the secret, delete) and each one's delivery log.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, KeyRound, ListChecks, Pause, Play, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog } from '../../components/Modal.jsx'
import { RowIconButton } from '../../components/RowIconButton.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { Loader } from '../../components/ui/Loader.jsx'
import { useDisclosure, useMutationError } from '../../hooks.js'
import { WEBHOOK_EVENTS } from '../../lib/constants.js'
import { formatDateTime } from '../../lib/utils.js'
import { webhookSchema } from '../../schemas/integrations.js'

const STATE = {
  queued: ['Queued', 'default'],
  running: ['Sending', 'default'],
  done: ['Delivered', 'success'],
  dead: ['Dead', 'danger'],
}

const KEY = ['integrations', 'webhooks']
const base = (id) => `/integrations/webhooks/${id}`

export default function IntegrationsTab() {
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEY })
  const hooks = useQuery({ queryKey: KEY, queryFn: async () => (await api.get('/integrations/webhooks')).data.data })

  // The secret of the endpoint just made or rotated: the only time the page ever has it.
  const [secret, setSecret] = useState(null)
  const [openLog, setOpenLog] = useState(null)
  const [toRotate, setToRotate] = useState(null)
  const [toDelete, setToDelete] = useState(null)
  const confirmRotate = useDisclosure()
  const confirmDelete = useDisclosure()

  const form = useForm({
    resolver: zodResolver(webhookSchema),
    defaultValues: { url: '', description: '', events: ['*'] },
  })
  const create = useMutation({
    mutationFn: async (values) => {
      const body = { url: values.url, events: values.events }
      if (values.description) body.description = values.description
      return (await api.post('/integrations/webhooks', body)).data.data
    },
    onSuccess: (data) => {
      form.reset({ url: '', description: '', events: ['*'] })
      setSecret({ url: data.url, value: data.secret })
      refresh()
    },
    onError: (err) => {
      const envelope = err.response?.data?.error
      if (envelope?.code === 'UNSAFE_URL') form.setError('url', { message: envelope.message })
    },
  })
  const update = useMutation({ mutationFn: ({ id, ...body }) => api.patch(base(id), body), onSuccess: refresh })
  const rotate = useMutation({
    mutationFn: async (id) => (await api.post(`${base(id)}/rotate-secret`, {})).data.data,
    onSuccess: (data) => {
      setSecret({ url: data.url, value: data.secret })
      refresh()
    },
  })
  const remove = useMutation({
    mutationFn: (id) => api.delete(base(id)),
    onSuccess: () => {
      setOpenLog(null)
      refresh()
    },
  })
  // A refused URL is shown on the URL field; everything else goes in the alert.
  const urlRefused = create.error?.response?.data?.error?.code === 'UNSAFE_URL'
  const error = useMutationError(...(urlRefused ? [update, rotate, remove] : [create, update, rotate, remove]))

  return (
    <div className="flex flex-col gap-8">
      <form
        onSubmit={form.handleSubmit((v) => create.mutate(v))}
        className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
        noValidate
      >
        <h2 className="font-serif text-lg font-semibold">Add a webhook endpoint</h2>
        <p className="text-sm text-muted">
          Nimbus sends each event as a signed JSON POST. Use an https URL that is reachable from the internet.
        </p>
        <FormField label="Endpoint URL" error={form.formState.errors.url}>
          <input
            className={inputClasses(form.formState.errors.url)}
            placeholder="https://example.com/hooks/nimbus"
            {...form.register('url')}
          />
        </FormField>
        <FormField label="Description" error={form.formState.errors.description}>
          <input className={inputClasses(form.formState.errors.description)} {...form.register('description')} />
        </FormField>
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">Events</legend>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" value="*" {...form.register('events')} />
            All events
          </label>
          <details className="text-sm">
            <summary className="cursor-pointer text-muted">Choose specific events</summary>
            <div className="mt-2 grid gap-1 sm:grid-cols-2">
              {WEBHOOK_EVENTS.map((type) => (
                <label key={type} className="flex items-center gap-2">
                  <input type="checkbox" value={type} {...form.register('events')} />
                  {type}
                </label>
              ))}
            </div>
          </details>
          {form.formState.errors.events && (
            <p role="alert" className="text-sm text-danger">
              {form.formState.errors.events.message}
            </p>
          )}
        </fieldset>
        <div>
          <Button type="submit" disabled={create.isPending}>
            Add endpoint
          </Button>
        </div>
      </form>
      <ErrorAlert message={error.message} />

      {secret && (
        <div role="status" className="flex flex-col gap-2 rounded-lg border border-warning bg-warning/10 p-4 text-sm">
          <p className="font-medium">Signing secret for {secret.url}</p>
          <code className="break-all rounded bg-card px-2 py-1">{secret.value}</code>
          <p>Copy it now. It will not be shown again; if you lose it, rotate the secret.</p>
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => navigator.clipboard?.writeText(secret.value)}>
              <Copy size={14} strokeWidth={1.75} />
              Copy
            </Button>
            <Button onClick={() => setSecret(null)}>I have saved it</Button>
          </div>
        </div>
      )}

      <div>
        <h2 className="mb-3 font-serif text-lg font-semibold">Endpoints</h2>
        {hooks.isLoading ? (
          <Loader className="h-5 w-5" />
        ) : hooks.isError ? (
          <ErrorAlert error={hooks.error} onRetry={hooks.refetch} />
        ) : hooks.data.length === 0 ? (
          <p className="text-sm text-muted">No endpoints yet.</p>
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            {hooks.data.map((hook) => (
              <div key={hook._id} className="border-b border-border px-4 py-3 last:border-0">
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="break-all text-sm font-medium">{hook.url}</p>
                    <p className="text-xs text-muted">
                      {hook.description && <span>{hook.description} · </span>}
                      <span>Secret …{hook.secretHint}</span>
                      {hook.previousSecretExpiresAt && (
                        <span> · old secret also accepted until {formatDateTime(hook.previousSecretExpiresAt)}</span>
                      )}
                    </p>
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <Badge variant={hook.active ? 'success' : 'warning'}>{hook.active ? 'Active' : 'Off'}</Badge>
                      {hook.events.includes('*') ? (
                        <Badge>Every event</Badge>
                      ) : (
                        hook.events.map((type) => <Badge key={type}>{type}</Badge>)
                      )}
                    </div>
                    {!hook.active && hook.disabledReason && (
                      <p className="mt-1 text-xs text-warning">{hook.disabledReason}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Button
                      variant="secondary"
                      aria-label={`Deliveries for ${hook.url}`}
                      aria-expanded={openLog === hook._id}
                      onClick={() => setOpenLog(openLog === hook._id ? null : hook._id)}
                    >
                      <ListChecks size={14} strokeWidth={1.75} />
                      Deliveries
                    </Button>
                    <Button
                      variant="secondary"
                      aria-label={`${hook.active ? 'Pause' : 'Resume'} ${hook.url}`}
                      onClick={() => update.mutate({ id: hook._id, active: !hook.active })}
                    >
                      {hook.active ? <Pause size={14} strokeWidth={1.75} /> : <Play size={14} strokeWidth={1.75} />}
                      {hook.active ? 'Pause' : 'Resume'}
                    </Button>
                    <RowIconButton
                      label={`Rotate secret for ${hook.url}`}
                      onClick={() => {
                        setToRotate(hook)
                        confirmRotate.open()
                      }}
                    >
                      <KeyRound size={16} strokeWidth={1.75} />
                    </RowIconButton>
                    <RowIconButton
                      label={`Delete ${hook.url}`}
                      onClick={() => {
                        setToDelete(hook)
                        confirmDelete.open()
                      }}
                    >
                      <Trash2 size={16} strokeWidth={1.75} />
                    </RowIconButton>
                  </div>
                </div>
                {openLog === hook._id && <DeliveryLog hookId={hook._id} />}
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmRotate.isOpen}
        onClose={confirmRotate.close}
        onConfirm={() => rotate.mutate(toRotate._id)}
        title="Rotate the signing secret?"
        description="A new secret is made and shown once. The old one keeps signing for 24 hours so your receiver can switch."
        confirmLabel="Rotate"
      />
      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => remove.mutate(toDelete._id)}
        title="Delete this endpoint?"
        description="Its delivery log is deleted with it, and nothing more is sent to it."
        confirmLabel="Delete"
      />
    </div>
  )
}

function DeliveryLog({ hookId }) {
  const queryClient = useQueryClient()
  const key = ['integrations', 'deliveries', hookId]
  const deliveries = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get(`${base(hookId)}/deliveries`)).data.data,
  })
  const refresh = () => queryClient.invalidateQueries({ queryKey: key })
  const redeliver = useMutation({
    mutationFn: (id) => api.post(`${base(hookId)}/deliveries/${id}/redeliver`),
    onSuccess: refresh,
  })
  const purge = useMutation({ mutationFn: () => api.post(`${base(hookId)}/deliveries/purge-dead`), onSuccess: refresh })
  const error = useMutationError(redeliver, purge)

  if (deliveries.isLoading) return <Loader className="mt-3 h-5 w-5" />
  if (deliveries.isError) return <ErrorAlert error={deliveries.error} onRetry={deliveries.refetch} className="mt-3" />
  const rows = deliveries.data
  return (
    <div className="mt-3 flex flex-col gap-2">
      <ErrorAlert message={error.message} />
      {rows.length === 0 ? (
        <p className="text-sm text-muted">Nothing has been sent to this endpoint yet.</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs uppercase text-muted">
              <tr>
                <th className="py-1 pr-3">Event</th>
                <th className="py-1 pr-3">State</th>
                <th className="py-1 pr-3">Tries</th>
                <th className="py-1 pr-3">Last result</th>
                <th className="py-1 pr-3">When</th>
                <th className="py-1" />
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => {
                const [label, variant] = STATE[d.state] ?? [d.state, 'default']
                return (
                  <tr key={d._id} className="border-t border-border">
                    <td className="py-1 pr-3">{d.eventType}</td>
                    <td className="py-1 pr-3">
                      <Badge variant={variant}>{label}</Badge>
                    </td>
                    <td className="py-1 pr-3">{d.attempts}</td>
                    <td className="py-1 pr-3">{d.lastError ?? (d.lastStatus ? `HTTP ${d.lastStatus}` : '')}</td>
                    <td className="py-1 pr-3">{formatDateTime(d.createdAt)}</td>
                    <td className="py-1 text-right">
                      {d.state !== 'running' && (
                        <Button variant="secondary" onClick={() => redeliver.mutate(d._id)}>
                          Redeliver
                        </Button>
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      {rows.some((d) => d.state === 'dead') && (
        <div>
          <Button variant="secondary" onClick={() => purge.mutate()}>
            Purge dead
          </Button>
        </div>
      )}
    </div>
  )
}
