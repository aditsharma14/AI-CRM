// The query behind the notifications bell and list.
import { useQuery } from '@tanstack/react-query'

import { api } from '../../api/client.js'

/** The latest notifications and `meta.unreadCount` for the bell badge. */
export function useNotifications() {
  return useQuery({
    queryKey: ['notifications', 'list'],
    queryFn: async () => (await api.get('/notifications', { params: { limit: 10 } })).data,
    // No WebSockets yet — polling every 30s is the deliberate, simple stand-in.
    refetchInterval: 30_000,
  })
}
