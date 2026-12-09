// Card and StatCard (a dashboard KPI), with every tone.
import { Banknote, Flame, Kanban, Percent, Users } from 'lucide-react'

import { Card, StatCard } from './Card.jsx'

export default { title: 'ui/Card' }

export const Plain = () => (
  <Card className="p-4">
    <h2 className="font-serif text-lg font-semibold">Leads by status</h2>
    <p className="text-sm text-muted">Any content sits on the card surface.</p>
  </Card>
)

export const StatCards = () => (
  <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
    <StatCard icon={Banknote} label="Open pipeline value" value="$42,000" tone="primary" />
    <StatCard icon={Flame} label="Total leads" value={128} tone="accent" />
    <StatCard icon={Kanban} label="Total deals" value={37} tone="success" />
    <StatCard icon={Percent} label="Win rate" value="31%" tone="warning" />
    <StatCard icon={Users} label="Lost" value={9} tone="danger" />
  </div>
)
