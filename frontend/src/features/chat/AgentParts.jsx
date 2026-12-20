// What the agent did in one answer: a chip per tool step, and a card per proposed change. A card is the only way a
// change happens: nothing is written until the person presses Confirm, and the server checks it again at that moment.
import { Check, CircleAlert, Loader2, Search, X } from 'lucide-react'
import { useState } from 'react'

import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { apiErrorMessage } from '../../lib/utils.js'
import { confirmAction, rejectAction } from './agentApi.js'

const LABELS = {
  search_records: 'Searched your records',
  get_lead: 'Read a lead',
  get_deal: 'Read a deal',
  list_activities: 'Listed activities',
  pipeline_summary: 'Read the pipeline',
  create_note: 'Prepared a note',
  create_activity: 'Prepared a task',
  move_deal_stage: 'Prepared a stage change',
}

export function AgentSteps({ steps }) {
  if (!steps?.length) return null
  return (
    <ul aria-label="Steps" className="mb-2 flex flex-wrap gap-1.5">
      {steps.map((s) => (
        <li
          key={s.id ?? s.name}
          title={s.message}
          className="inline-flex items-center gap-1 rounded-full border border-border px-2 py-0.5 text-xs text-muted"
        >
          {s.status === 'running' ? (
            <Loader2 size={12} className="motion-safe:animate-spin" aria-hidden="true" />
          ) : s.ok === false || s.status === 'error' ? (
            <CircleAlert size={12} aria-hidden="true" />
          ) : (
            <Search size={12} aria-hidden="true" />
          )}
          {LABELS[s.name] ?? s.name}
          {(s.ok === false || s.status === 'error') && <span className="sr-only"> (failed)</span>}
        </li>
      ))}
    </ul>
  )
}

const STATE_TEXT = {
  done: ['success', 'Done'],
  rejected: ['default', 'Rejected'],
  expired: ['warning', 'Expired'],
  failed: ['danger', 'Not applied'],
  confirming: ['default', 'Applying'],
}

function ProposalCard({ proposal, onChange }) {
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState(null)
  const act = async (fn, next) => {
    setBusy(true)
    setProblem(null)
    try {
      await fn(proposal.id)
      onChange(proposal.id, { state: next })
    } catch (err) {
      const status = err?.response?.status
      const code = err?.response?.data?.error?.code
      if (code === 'ACTION_EXPIRED') onChange(proposal.id, { state: 'expired' })
      else if (code === 'ACTION_NOT_PENDING') onChange(proposal.id, { state: 'done' })
      else {
        setProblem(apiErrorMessage(err))
        if (status === 403 || status === 404) onChange(proposal.id, { state: 'failed' })
      }
    } finally {
      setBusy(false)
    }
  }
  const [variant, label] = STATE_TEXT[proposal.state] ?? []
  return (
    <li className="rounded-md border border-border-strong bg-card px-3 py-2">
      <p className="text-sm font-medium">{proposal.summary}</p>
      {/* Every field the write will use, in full: a long note is scrolled, never cut (audit R1-01). */}
      {proposal.details?.length > 0 && (
        <dl className="mt-1 space-y-1 text-sm">
          {proposal.details.map((d) => (
            <div key={d.label}>
              <dt className="text-xs text-muted">{d.label}</dt>
              <dd
                aria-label={d.label}
                className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded border border-border bg-surface px-2 py-1"
              >
                {d.value}
              </dd>
            </div>
          ))}
        </dl>
      )}
      {proposal.state === 'pending' ? (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => act(confirmAction, 'done')} disabled={busy}>
            <Check size={14} strokeWidth={1.75} aria-hidden="true" />
            Confirm
          </Button>
          <Button size="sm" variant="secondary" onClick={() => act(rejectAction, 'rejected')} disabled={busy}>
            <X size={14} strokeWidth={1.75} aria-hidden="true" />
            Reject
          </Button>
        </div>
      ) : (
        <p className="mt-1">
          <Badge variant={variant}>{label}</Badge>
        </p>
      )}
      {problem && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {problem}
        </p>
      )}
    </li>
  )
}

export function Proposals({ proposals, onChange }) {
  if (!proposals?.length) return null
  return (
    <ul aria-label="Proposed changes" className="mt-3 space-y-2">
      {proposals.map((p) => (
        <ProposalCard key={p.id} proposal={p} onChange={onChange} />
      ))}
    </ul>
  )
}
