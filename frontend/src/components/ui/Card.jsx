// Card: a bordered surface. StatCard is a dashboard KPI in one.
import { cn } from '../../lib/utils.js'

export function Card({ as: Tag = 'div', className, children, ...props }) {
  return (
    <Tag className={cn('rounded-lg border border-border bg-card p-4', className)} {...props}>
      {children}
    </Tag>
  )
}

// Icon tint per stat card: a fixed lookup, because Tailwind only generates classes it can see written out in full.
const STAT_ICON_COLORS = {
  primary: 'bg-primary-50 text-primary',
  success: 'bg-success/10 text-success',
  warning: 'bg-warning/10 text-warning',
  danger: 'bg-danger/10 text-danger',
  accent: 'bg-accent-50 text-accent',
}

/** A single dashboard KPI number in a card, e.g. "Open Pipeline · $42,000". */
export function StatCard({ icon: Icon, label, value, tone = 'primary' }) {
  return (
    // A named group, so assistive tech (and tests) can find "the Win rate card".
    <Card role="group" aria-label={label}>
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">{label}</p>
        {Icon && (
          <span className={cn('flex h-7 w-7 items-center justify-center rounded-md', STAT_ICON_COLORS[tone])}>
            <Icon size={15} strokeWidth={1.75} />
          </span>
        )}
      </div>
      {/* A div, not a p: a value may be several lines (one per currency). */}
      <div className="font-serif text-2xl font-semibold">{value}</div>
    </Card>
  )
}
