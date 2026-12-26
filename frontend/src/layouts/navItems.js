// @ts-check
// The shell's link list and the titles the breadcrumb knows.
import {
  Building2,
  Calendar,
  Flame,
  Kanban,
  LayoutDashboard,
  ListChecks,
  MessagesSquare,
  Settings,
  Users,
} from 'lucide-react'

export const NAV_ITEMS = [
  { to: '/', label: 'Dashboard', end: true, icon: LayoutDashboard },
  { to: '/leads', label: 'Leads', icon: Flame },
  { to: '/contacts', label: 'Contacts', icon: Users },
  { to: '/companies', label: 'Companies', icon: Building2 },
  { to: '/deals', label: 'Pipeline', icon: Kanban },
  { to: '/tasks', label: 'Tasks', icon: ListChecks },
  { to: '/calendar', label: 'Calendar', icon: Calendar },
  // Shown to roles that may use AI (the page itself says so when the workspace has AI off).
  { to: '/chat', label: 'Chat', icon: MessagesSquare, needs: ['ai', 'use'] },
]

// Settings isn't in NAV_ITEMS (it's rendered as its own link below the main
// list, visible to every role), but the breadcrumb still needs to know its
// label — this is the one extra entry that covers it.
export const SETTINGS_ITEM = { to: '/settings', label: 'Settings', icon: Settings }
export const BREADCRUMB_ITEMS = [...NAV_ITEMS, SETTINGS_ITEM]
