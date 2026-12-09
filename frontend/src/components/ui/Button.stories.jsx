// Button: variants, sizes, the icon-only square, loading and disabled. Below md every size is at least 44 px tall.
import { Plus, Trash2 } from 'lucide-react'

import { Button } from './Button.jsx'

export default { title: 'ui/Button' }

export const Variants = () => (
  <div className="flex flex-wrap gap-3">
    <Button>Primary</Button>
    <Button variant="secondary">Secondary</Button>
    <Button variant="ghost">Ghost</Button>
    <Button variant="danger">Danger</Button>
  </div>
)

export const Sizes = () => (
  <div className="flex flex-wrap items-center gap-3">
    <Button size="sm">Small</Button>
    <Button size="md">Medium</Button>
    <Button size="lg">Large</Button>
  </div>
)

export const WithIcon = () => (
  <Button>
    <Plus size={16} strokeWidth={1.75} />
    New lead
  </Button>
)

export const IconOnly = () => (
  <div className="flex items-center gap-3">
    <Button iconOnly size="sm" variant="ghost" aria-label="Delete">
      <Trash2 size={16} strokeWidth={1.75} />
    </Button>
    <Button iconOnly variant="secondary" aria-label="Add">
      <Plus size={18} strokeWidth={1.75} />
    </Button>
    <Button iconOnly size="lg" aria-label="Add">
      <Plus size={20} strokeWidth={1.75} />
    </Button>
  </div>
)

export const States = () => (
  <div className="flex flex-wrap gap-3">
    <Button loading>Saving</Button>
    <Button disabled>Disabled</Button>
    <Button variant="secondary" disabled>
      Disabled
    </Button>
  </div>
)
