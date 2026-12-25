// One lead: its details, its history (activities and notes, newest first) and the AI brief, whose citations scroll
// to the history entry they rest on (history-<id>).
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, CalendarClock, MessageSquareText, Phone, Users } from 'lucide-react'
import { Link, useParams } from 'react-router-dom'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { EmptyState } from '../../components/ui/EmptyState.jsx'
import { PageSkeleton } from '../../components/ui/Skeleton.jsx'
import { formatDate } from '../../lib/utils.js'
import { LeadBriefCard } from '../ai/LeadBriefCard.jsx'
import { EmailLead } from './EmailLead.jsx'
import { historyOf } from './history.js'
import { ScoreChip, ScoreReasons } from './ScoreChip.jsx'

const STATUS_VARIANT = { qualified: 'success', converted: 'success', unqualified: 'danger', contacted: 'warning' }
const ICON = { call: Phone, meeting: Users, task: CalendarClock, event: CalendarClock, note: MessageSquareText }

const list = async (path, params) => (await api.get(path, { params })).data.data

export default function LeadDetailPage() {
  const { id } = useParams()
  const lead = useQuery({
    queryKey: ['leads', 'detail', id],
    queryFn: async () => (await api.get(`/leads/${id}`)).data.data,
  })
  const scope = { entityType: 'lead', entityId: id }
  const activities = useQuery({
    queryKey: ['activities', 'list', 'lead', id],
    queryFn: () => list('/activities', { ...scope, limit: 100 }),
  })
  const notes = useQuery({
    queryKey: ['notes', 'list', 'lead', id],
    queryFn: () => list('/notes', { ...scope, limit: 100 }),
  })

  if (lead.isLoading) return <PageSkeleton />
  if (lead.isError) {
    const missing = lead.error?.response?.status === 404
    return (
      <div>
        <BackLink />
        {missing ? (
          <EmptyState
            title="Lead not found"
            description="It may have been deleted, or it belongs to another workspace."
          />
        ) : (
          <ErrorAlert error={lead.error} onRetry={() => lead.refetch()} />
        )}
      </div>
    )
  }

  const l = lead.data
  const history = historyOf(activities.data, notes.data)
  return (
    <div>
      <BackLink />
      <header className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="min-w-0 break-words font-serif text-lg font-semibold">{l.name}</h1>
          <Badge variant={STATUS_VARIANT[l.status]}>{l.status}</Badge>
          <ScoreChip prediction={l.prediction} />
        </div>
        <p className="mt-1 break-words text-sm text-muted">
          {[l.companyId?.name, l.email, l.phone, l.source && `from ${l.source}`, `score ${l.score ?? 0}`]
            .filter(Boolean)
            .join(' · ')}
        </p>
        <EmailLead lead={l} />
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <div>
          <ScoreReasons prediction={l.prediction} />
          {/* key: a different lead starts with no brief on screen */}
          <LeadBriefCard key={id} leadId={id} history={history} />
        </div>

        <section aria-labelledby="history-heading">
          <h2 id="history-heading" className="mb-3 font-serif text-lg font-semibold">
            History
          </h2>
          <ErrorAlert error={activities.error ?? notes.error} />
          {history.length === 0 && !activities.isLoading && !notes.isLoading ? (
            <EmptyState
              title="No history yet"
              description="Calls, meetings, tasks and notes for this lead show here."
            />
          ) : (
            <ol className="space-y-2">
              {history.map((item) => {
                const Icon = ICON[item.kind] ?? CalendarClock
                return (
                  <li
                    key={item.id}
                    id={`history-${item.id}`}
                    tabIndex={-1}
                    className="scroll-mt-24 rounded-md border border-border p-3 transition-colors duration-700"
                  >
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <Icon size={15} strokeWidth={1.75} aria-hidden="true" className="text-muted" />
                      <span className="font-medium">{item.title}</span>
                      {item.status === 'open' && <Badge variant="warning">open</Badge>}
                      <span className="ml-auto text-xs text-muted">{formatDate(item.date)}</span>
                    </div>
                    {item.text && <p className="mt-1 whitespace-pre-line text-sm">{item.text}</p>}
                  </li>
                )
              })}
            </ol>
          )}
        </section>
      </div>
    </div>
  )
}

function BackLink() {
  return (
    <Link
      to="/leads"
      className="mb-3 inline-flex min-h-touch min-w-touch items-center gap-1 text-sm text-muted hover:underline md:min-h-0 md:min-w-0"
    >
      <ArrowLeft size={14} aria-hidden="true" /> Leads
    </Link>
  )
}
