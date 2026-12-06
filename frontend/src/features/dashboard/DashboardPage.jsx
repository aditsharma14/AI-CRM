// Overview (KPIs, funnel) and Reports (won/lost by month) tabs.
import { useQuery } from '@tanstack/react-query'
import { Banknote, Flame, History, Kanban, Percent } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { EmptyState, Loader, StatCard, Tabs } from '../../components/ui.jsx'
import { useSession } from '../../context/SessionContext.jsx'
import { usePipelineStages } from '../../hooks.js'
import { cn, formatCurrency, formatDateTime } from '../../lib/utils.js'

// The default staleTime (see lib/queryClient.js) is 30s, which is right for
// most lists but wrong here: these numbers are a *summary of everything
// else* (leads, deals...), and creating a lead elsewhere has no way to know
// it should invalidate a totally separate ['dashboard'] query. staleTime: 0
// means "always treat this as stale," so it refetches every time you land
// on the page — the simple, honest fix for a summary view.
function useDashboardOverview() {
  return useQuery({
    queryKey: ['dashboard', 'overview'],
    queryFn: async () => (await api.get('/dashboard/overview')).data.data,
    staleTime: 0,
  })
}

function useDashboardReports() {
  return useQuery({
    queryKey: ['dashboard', 'reports'],
    queryFn: async () => (await api.get('/dashboard/reports')).data.data,
    staleTime: 0,
  })
}

/** The org's currency (USD for a session from before orgs had one). */
function useOrgCurrency() {
  return useSession().org?.currency ?? 'USD'
}

/**
 * Per-currency totals ([{ currency, value }]) in display order: the org's currency first, the others by code. The API
 * never converts between currencies (there are no exchange rates), so neither does the UI.
 */
function orderTotals(totals, orgCurrency) {
  const rank = (currency) => (currency === orgCurrency ? 0 : 1)
  return [...totals].sort((a, b) => rank(a.currency) - rank(b.currency) || a.currency.localeCompare(b.currency))
}

/** One line per currency, each its own element (`data-currency`) so a line can be found on its own. */
function MoneyLines({ totals, prefix, orgCurrency, className }) {
  const lines = orderTotals(totals, orgCurrency)
  // No deals: a zero in the org's currency, as before.
  if (lines.length === 0)
    return (
      <span className={className}>
        {prefix}
        {formatCurrency(0, orgCurrency)}
      </span>
    )
  return lines.map(({ currency, value }, i) => (
    <span key={currency} data-currency={currency} className={cn('block', className)}>
      {i === 0 ? prefix : ''}
      {formatCurrency(value, currency)}
    </span>
  ))
}

/**
 * A horizontal bar list — e.g. "12 leads are 'new', 4 are 'qualified'…".
 * `rows` is [{ label, value, formattedValue }]; bar width is each row's
 * value relative to the largest value in the list.
 */
function BreakdownBars({ rows, emptyLabel }) {
  const max = Math.max(1, ...rows.map((r) => r.value))
  if (rows.length === 0) {
    return <p className="py-6 text-center text-sm text-muted dark:text-muted-dark">{emptyLabel}</p>
  }
  return (
    <div className="flex flex-col gap-3">
      {rows.map((row) => (
        <div key={row.label}>
          <div className="mb-1 flex items-center justify-between text-sm">
            <span className="capitalize">{row.label}</span>
            <span className="font-medium">{row.formattedValue ?? row.value}</span>
          </div>
          <div className="h-2 rounded-full bg-black/[0.04] dark:bg-white/[0.06]">
            <div className="h-2 rounded-full bg-primary" style={{ width: `${(row.value / max) * 100}%` }} />
          </div>
        </div>
      ))}
    </div>
  )
}

function OverviewTab() {
  const { data, isLoading, isError, error, refetch } = useDashboardOverview()
  const { labelFor, positionOf } = usePipelineStages()
  const orgCurrency = useOrgCurrency()

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader className="h-6 w-6" />
      </div>
    )
  }
  // Zeros would look like real numbers.
  if (isError) return <ErrorAlert error={error} onRetry={refetch} />

  const leadsByStatus = data?.leadsByStatus ?? {}
  const totalLeads = Object.values(leadsByStatus).reduce((sum, n) => sum + n, 0)
  // A funnel reads top to bottom in pipeline order, not aggregation order.
  const dealsByStage = [...(data?.dealsByStage ?? [])].sort((a, b) => positionOf(a.stageKey) - positionOf(b.stageKey))
  const totalDeals = dealsByStage.reduce((sum, s) => sum + s.count, 0)
  const recentActivity = data?.recentActivity ?? []

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          icon={Banknote}
          label="Open pipeline value"
          value={<MoneyLines totals={data?.openPipelineTotals ?? []} orgCurrency={orgCurrency} />}
          tone="primary"
        />
        <StatCard icon={Flame} label="Total leads" value={totalLeads} tone="accent" />
        <StatCard icon={Kanban} label="Total deals" value={totalDeals} tone="success" />
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <div className="rounded-lg border border-border bg-card p-5 dark:border-border-dark dark:bg-card-dark">
          <h2 className="mb-4 font-serif text-lg font-semibold">Leads by status</h2>
          <BreakdownBars
            rows={Object.entries(leadsByStatus).map(([label, value]) => ({ label, value }))}
            emptyLabel="No leads yet — create one to see this fill in."
          />
        </div>

        <div className="rounded-lg border border-border bg-card p-5 dark:border-border-dark dark:bg-card-dark">
          <h2 className="mb-4 font-serif text-lg font-semibold">Deals by stage</h2>
          <BreakdownBars
            rows={dealsByStage.map((s) => ({
              label: labelFor(s.stageKey),
              value: s.count,
              formattedValue: <MoneyLines totals={s.totals} prefix={`${s.count} · `} orgCurrency={orgCurrency} />,
            }))}
            emptyLabel="No deals yet — convert a lead to start the pipeline."
          />
        </div>
      </div>

      <div className="rounded-lg border border-border bg-card p-5 dark:border-border-dark dark:bg-card-dark">
        <h2 className="mb-4 font-serif text-lg font-semibold">Recent activity</h2>
        {recentActivity.length === 0 ? (
          <EmptyState title="Nothing has happened yet" description="Activity across your org will show up here." />
        ) : (
          <ul className="flex flex-col gap-3">
            {recentActivity.map((entry) => (
              <li key={entry._id} className="flex items-start gap-3 text-sm">
                <History size={16} strokeWidth={1.75} className="mt-0.5 shrink-0 text-muted dark:text-muted-dark" />
                <div>
                  <p>{entry.message}</p>
                  <p className="text-xs text-muted dark:text-muted-dark">
                    {entry.userId?.name ?? 'Someone'} · {formatDateTime(entry.createdAt)}
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  )
}

function ReportsTab() {
  const { data, isLoading, isError, error, refetch } = useDashboardReports()
  const orgCurrency = useOrgCurrency()

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader className="h-6 w-6" />
      </div>
    )
  }
  // Zeros would look like real numbers.
  if (isError) return <ErrorAlert error={error} onRetry={refetch} />

  // The API returns one row per (year, month, won|lost) combination — group
  // them into one row per month so they can be drawn as a single bar pair.
  const monthKey = (row) => `${row._id.year}-${String(row._id.month).padStart(2, '0')}`
  const monthLabel = (row) =>
    new Date(row._id.year, row._id.month - 1, 1).toLocaleDateString(undefined, { month: 'short', year: '2-digit' })

  // One chart per currency: bars of different currencies can't share a scale. Only the currencies that have a closed
  // deal get one, the org's first.
  const byCurrency = new Map()
  for (const row of data?.wonLostByMonth ?? []) {
    for (const { currency, value } of row.totals) {
      const months = byCurrency.get(currency) ?? new Map()
      const key = monthKey(row)
      const entry = months.get(key) ?? { label: monthLabel(row), won: 0, lost: 0 }
      entry[row._id.status] = value
      months.set(key, entry)
      byCurrency.set(currency, months)
    }
  }
  const charts = orderTotals(
    [...byCurrency.keys()].map((currency) => ({ currency })),
    orgCurrency,
  ).map(({ currency }) => ({ currency, months: [...byCurrency.get(currency).values()] }))

  return (
    <div className="flex flex-col gap-6">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <StatCard
          icon={Percent}
          label="Win rate"
          value={data?.winRate == null ? '—' : `${Math.round(data.winRate * 100)}%`}
          tone="success"
        />
        <StatCard icon={Kanban} label="Deals won" value={data?.won ?? 0} tone="success" />
        <StatCard icon={Kanban} label="Deals lost" value={data?.lost ?? 0} tone="danger" />
      </div>

      {charts.length === 0 ? (
        <div className="rounded-lg border border-border bg-card p-5 dark:border-border-dark dark:bg-card-dark">
          <h2 className="mb-4 font-serif text-lg font-semibold">Won vs. lost, by month</h2>
          <EmptyState title="No closed deals yet" description="Win or lose a deal and this chart fills in." />
        </div>
      ) : (
        charts.map(({ currency, months }) => {
          const maxValue = Math.max(1, ...months.flatMap((m) => [m.won, m.lost]))
          const money = (value) => formatCurrency(value, currency)
          return (
            <div
              key={currency}
              data-currency={currency}
              className="rounded-lg border border-border bg-card p-5 dark:border-border-dark dark:bg-card-dark"
            >
              <h2 className="mb-4 font-serif text-lg font-semibold">
                Won vs. lost, by month{charts.length > 1 ? ` (${currency})` : ''}
              </h2>
              <div className="flex items-end gap-4" style={{ height: 160 }}>
                {months.map((m) => (
                  <div key={m.label} className="flex flex-1 flex-col items-center gap-2">
                    <div className="flex h-32 items-end gap-1">
                      <div
                        className={cn(
                          'w-3 rounded-t',
                          m.won === 0 ? 'bg-black/[0.06] dark:bg-white/[0.08]' : 'bg-success',
                        )}
                        style={{ height: `${Math.max(4, (m.won / maxValue) * 100)}%` }}
                        title={`Won: ${money(m.won)}`}
                      />
                      <div
                        className={cn(
                          'w-3 rounded-t',
                          m.lost === 0 ? 'bg-black/[0.06] dark:bg-white/[0.08]' : 'bg-danger',
                        )}
                        style={{ height: `${Math.max(4, (m.lost / maxValue) * 100)}%` }}
                        title={`Lost: ${money(m.lost)}`}
                      />
                    </div>
                    <span className="text-xs text-muted dark:text-muted-dark">{m.label}</span>
                  </div>
                ))}
              </div>
            </div>
          )
        })
      )}
    </div>
  )
}

export default function DashboardPage() {
  const [tab, setTab] = useState('overview')

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-serif text-xl font-semibold">Dashboard</h1>
      <Tabs
        tabs={[
          { key: 'overview', label: 'Overview' },
          { key: 'reports', label: 'Reports' },
        ]}
        active={tab}
        onChange={setTab}
      />
      {tab === 'overview' ? <OverviewTab /> : <ReportsTab />}
    </div>
  )
}
