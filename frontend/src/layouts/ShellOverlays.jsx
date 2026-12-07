// The shell's three Radix overlays: the mobile navigation drawer, the account menu and the notifications popover.
// Lazy (see preloadOverlays.js), so nothing here is in the first load.
import { LogOut } from 'lucide-react'
import { useState } from 'react'

import { Drawer } from '../components/ui/Drawer.jsx'
import { DropdownMenu } from '../components/ui/DropdownMenu.jsx'
import { Popover } from '../components/ui/Popover.jsx'
import NotificationsList from '../features/notifications/NotificationsList.jsx'

/** The sidebar's links as a drawer, for screens below md. `children` is the nav. */
export function MobileNav({ open, onOpenChange, children }) {
  return (
    <Drawer open={open} onOpenChange={onOpenChange} title="Nimbus CRM" side="left">
      {children}
    </Drawer>
  )
}

export function ProfileMenu({ user, onLogout, trigger, defaultOpen }) {
  return (
    <DropdownMenu
      defaultOpen={defaultOpen}
      trigger={trigger}
      items={[
        { type: 'label', label: user?.name, description: user?.email },
        { type: 'separator' },
        { label: 'Log out', icon: LogOut, onSelect: onLogout, danger: true },
      ]}
    />
  )
}

export function NotificationsMenu({ trigger, defaultOpen = false }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <Popover trigger={trigger} open={open} onOpenChange={setOpen}>
      <NotificationsList onClose={() => setOpen(false)} />
    </Popover>
  )
}
