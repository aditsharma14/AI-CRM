// The notifications panel's content: the latest ten, mark-read and mark-all-read. Only the lazy shell overlays import
// it, so it stays out of the first load (the bell and its unread count are in NotificationsPanel.jsx).
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CheckCheck, Inbox } from 'lucide-react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { Loader } from '../../components/ui/Loader.jsx'
import { cn, formatDateTime } from '../../lib/utils.js'
import { useNotifications } from './useNotifications.js'

export default function NotificationsList({ onClose }) {
  const { data, isLoading } = useNotifications()
  const queryClient = useQueryClient()
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['notifications'] })

  const markRead = useMutation({
    mutationFn: (/** @type {string} */ id) => api.patch(`/notifications/${id}/read`),
    onSuccess: invalidate,
  })
  const markAllRead = useMutation({
    mutationFn: () => api.patch('/notifications/read-all'),
    onSuccess: invalidate,
  })

  const notifications = data?.data ?? []

  return (
    <>
      <div className="flex items-center justify-between border-b border-border px-4 py-3">
        <p className="text-sm font-medium">Notifications</p>
        <button
          type="button"
          onClick={() => markAllRead.mutate()}
          className="flex min-h-touch items-center gap-1 text-xs md:min-h-8 text-muted hover:text-text"
        >
          <CheckCheck size={14} strokeWidth={1.75} />
          Mark all read
        </button>
      </div>

      {(markRead.isError || markAllRead.isError) && (
        <ErrorAlert
          className="mx-4 mt-3 mb-0"
          message="Couldn't mark that as read. Check your connection and try again."
          onRetry={() =>
            markAllRead.isError ? markAllRead.mutate() : markRead.mutate(markRead.variables, { onSuccess: onClose })
          }
        />
      )}

      <div className="max-h-96 overflow-y-auto">
        {isLoading ? (
          <div className="flex justify-center py-8">
            <Loader className="h-5 w-5" />
          </div>
        ) : notifications.length === 0 ? (
          <div className="flex flex-col items-center gap-2 py-10 text-center">
            <Inbox size={24} strokeWidth={1.75} className="text-muted" />
            <p className="text-sm text-muted">You're all caught up.</p>
          </div>
        ) : (
          notifications.map((note) => (
            <button
              key={note._id}
              onClick={() => {
                // Closes once the server has it; a failure keeps the panel open with a Retry (above).
                if (note.read) onClose()
                else markRead.mutate(note._id, { onSuccess: onClose })
              }}
              className={cn(
                'flex w-full flex-col gap-1 border-b border-border px-4 py-3 text-left last:border-0 hover:bg-text/[0.03]',
                !note.read && 'bg-primary-50',
              )}
            >
              <div className="flex items-start gap-2">
                {!note.read && <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-primary" />}
                <p className={cn('text-sm', note.read ? 'text-muted' : 'text-text')}>{note.message}</p>
              </div>
              <p className="pl-3.5 text-xs text-muted">{formatDateTime(note.createdAt)}</p>
            </button>
          ))
        )}
      </div>
    </>
  )
}
