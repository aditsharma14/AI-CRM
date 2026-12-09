// DropdownMenu on Radix: items with icons, a danger item, a disabled one, a label and a separator. Rows are 44 px below md.
import { Copy, MoreHorizontal, Pencil, Trash2 } from 'lucide-react'

import { Button } from './Button.jsx'
import { DropdownMenu } from './DropdownMenu.jsx'

export default { title: 'ui/DropdownMenu' }

const ITEMS = [
  { label: 'Edit', icon: Pencil, onSelect: () => {} },
  { label: 'Duplicate', icon: Copy, onSelect: () => {}, disabled: true },
  { type: 'separator' },
  { label: 'Delete', icon: Trash2, onSelect: () => {}, danger: true },
]

const trigger = (
  <Button variant="ghost" iconOnly aria-label="Actions">
    <MoreHorizontal size={18} strokeWidth={1.75} />
  </Button>
)

export const Closed = () => (
  <div className="flex justify-end">
    <DropdownMenu trigger={trigger} items={ITEMS} />
  </div>
)

export const Open = () => (
  <div className="flex h-64 justify-end">
    <DropdownMenu trigger={trigger} items={ITEMS} defaultOpen />
  </div>
)

export const WithLabel = () => (
  <div className="flex h-64 justify-start">
    <DropdownMenu
      trigger={trigger}
      align="start"
      defaultOpen
      items={[{ type: 'label', label: 'Ritu Agarwal' }, ...ITEMS]}
    />
  </div>
)
