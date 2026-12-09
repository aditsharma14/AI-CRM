// Popover on Radix: a panel anchored to a trigger (the notifications bell uses it).
import { Bell } from 'lucide-react'
import { useState } from 'react'

import { Button } from './Button.jsx'
import { Popover } from './Popover.jsx'

export default { title: 'ui/Popover' }

const trigger = (
  <Button variant="ghost" iconOnly aria-label="Notifications">
    <Bell size={18} strokeWidth={1.75} />
  </Button>
)

export const Closed = () => (
  <div className="flex justify-end">
    <Popover trigger={trigger}>
      <p className="p-3 text-sm">You're all caught up.</p>
    </Popover>
  </div>
)

export const Open = () => (
  <div className="flex h-48 justify-end">
    <Popover trigger={trigger} defaultOpen>
      <p className="p-3 text-sm">You're all caught up.</p>
    </Popover>
  </div>
)

export const Controlled = () => {
  const [open, setOpen] = useState(true)
  return (
    <div className="flex h-48 justify-start">
      <Popover trigger={trigger} open={open} onOpenChange={setOpen} align="start">
        <p className="p-3 text-sm">Aligned to the start.</p>
      </Popover>
    </div>
  )
}
