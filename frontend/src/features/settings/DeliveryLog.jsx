// A webhook's delivery log: state, attempts, redeliver and purge (split out of IntegrationsTab.jsx).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { Loader } from '../../components/ui/Loader.jsx'
import { useMutationError } from '../../hooks.js'
import { formatDateTime } from '../../lib/utils.js'
import { base } from './webhookBase.js'

const STATE = {
  queued: ['Queued', 'default'],
  running: ['Sending', 'default'],
  done: ['Delivered', 'success'],
  dead: ['Dead', 'danger'],
}

export function DeliveryLog({ hookId }) {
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
