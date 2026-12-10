// The notifications bell with its unread count, and the query behind it. The panel's content is NotificationsList.jsx.
import { useQuery } from '@tanstack/react-query'
import { Bell } from 'lucide-react'

import { api } from '../../api/client.js'

/** The latest notifications and `meta.unreadCount` for the bell badge. */
// eslint-disable-next-line react-refresh/only-export-components
export function useNotifications() {
  return useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: async () => (await api.get('/notifications', { params: { limit: 10 } })).data,
    // No WebSockets yet — polling every 30s is the deliberate, simple stand-in.
    refetchInterval: 30_000,
  })
}

/** The bell icon + unread-count badge in AppLayout's header. Spreads its props so it can be a Radix trigger. */
export function NotificationsBell(props) {
  const { data } = useNotifications()
  const unreadCount = data?.meta?.unreadCount ?? 0

  return (
    <button
      type="button"
      className="relative flex h-touch w-touch items-center justify-center rounded-md hover:bg-text/5 md:h-9 md:w-9"
      aria-label={unreadCount > 0 ? `Notifications (${unreadCount} unread)` : 'Notifications'}
      {...props}
    >
      <Bell size={18} strokeWidth={1.75} />
      {unreadCount > 0 && (
        <span
          aria-hidden="true"
          className="absolute right-0.5 top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-[10px] font-medium text-danger-fg"
        >
          {unreadCount > 9 ? '9+' : unreadCount}
        </span>
      )}
    </button>
  )
}
