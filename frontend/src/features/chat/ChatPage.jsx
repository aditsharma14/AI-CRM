// The chat page, a lazy chunk. Saved conversations beside the thread (a drawer below md), the messages, the composer.
// A visually hidden polite status line announces "Answering" once and then the finished answer once; the streamed text
// itself is not a live region (a screen reader would read every token).
import { useQueryClient } from '@tanstack/react-query'
import { Menu } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { Button } from '../../components/ui/Button.jsx'
import { ConfirmDialog } from '../../components/ui/Dialog.jsx'
import { Drawer } from '../../components/ui/Drawer.jsx'
import { EmptyState } from '../../components/ui/EmptyState.jsx'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { useSession } from '../../context/SessionContext.jsx'
import { useAppConfig } from '../../hooks.js'
import { apiErrorMessage } from '../../lib/utils.js'
import { loadThread, refreshThreads, useDeleteThread, useThreads } from './chatApi.js'
import { Composer } from './Composer.jsx'
import { MessageView } from './MessageView.jsx'
import { ThreadList } from './ThreadList.jsx'
import { useChat } from './useChat.js'

export default function ChatPage() {
  const { can } = useSession()
  const { aiEnabled, isLoading: configLoading } = useAppConfig()
  const allowed = can('ai', 'use')
  const queryClient = useQueryClient()
  const threads = useThreads(allowed && aiEnabled)
  const removeThread = useDeleteThread()

  const chat = useChat({ onSettled: () => refreshThreads(queryClient) })
  const [drawer, setDrawer] = useState(false)
  const [toDelete, setToDelete] = useState(null)
  const [openError, setOpenError] = useState(null)
  const inputRef = useRef(null)
  const newRef = useRef(null)
  const endRef = useRef(null)
  const stick = useRef(true)

  const last = chat.messages.at(-1)
  useEffect(() => {
    if (stick.current) endRef.current?.scrollIntoView?.({ block: 'end' })
  }, [chat.messages])

  const openThread = useCallback(
    async (id) => {
      setDrawer(false)
      setOpenError(null)
      try {
        const { messages } = await loadThread(id)
        chat.open(id, messages)
        stick.current = true
        inputRef.current?.focus()
      } catch (err) {
        setOpenError(apiErrorMessage(err))
      }
    },
    [chat],
  )
  const newChat = () => {
    setDrawer(false)
    setOpenError(null)
    chat.open(null)
    inputRef.current?.focus()
  }

  if (configLoading) return null
  if (!allowed || !aiEnabled) {
    return (
      <>
        <PageHeader title="Chat" />
        <EmptyState
          title={allowed ? 'AI features are turned off for this workspace.' : 'Chat is not available for your role.'}
          description={allowed ? 'An owner can turn them on.' : undefined}
        />
      </>
    )
  }

  const announcement = chat.streaming
    ? 'Answering…'
    : last?.role === 'assistant' && last.status === 'complete'
      ? last.content
      : ''

  const list = (
    <ThreadList
      query={threads}
      activeId={chat.threadId}
      onOpen={openThread}
      onDelete={setToDelete}
      onNew={newChat}
      newRef={newRef}
    />
  )

  return (
    <>
      <PageHeader
        title="Chat"
        description="Ask a question; answers come from your own records, with sources."
        actions={
          <Button variant="secondary" className="md:hidden" onClick={() => setDrawer(true)}>
            <Menu size={16} strokeWidth={1.75} aria-hidden="true" />
            Conversations
          </Button>
        }
      />
      <div className="flex h-[calc(100dvh-18rem)] min-h-[20rem] md:h-[calc(100dvh-12rem)] gap-4">
        <aside className="hidden w-64 shrink-0 flex-col md:flex">{list}</aside>
        <section aria-label="Conversation" className="flex min-w-0 flex-1 flex-col">
          <div
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-3 pr-1"
            onScroll={(e) => {
              const el = e.currentTarget
              stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
            }}
          >
            {openError && (
              <p role="alert" className="text-sm text-danger">
                {openError}
              </p>
            )}
            {chat.messages.length === 0 && !openError && (
              <EmptyState
                title="Ask about your CRM"
                description="For example: which deals are closing this month, or what did we last discuss with Acme?"
                className="m-auto"
              />
            )}
            {chat.messages.map((m, i) => (
              <MessageView
                key={m.key}
                message={m}
                isLast={i === chat.messages.length - 1}
                onRetry={chat.retry}
                onFeedback={chat.setFeedback}
                onProposal={chat.setProposal}
              />
            ))}
            <div ref={endRef} />
          </div>
          <div role="status" aria-live="polite" className="sr-only">
            {announcement}
          </div>
          <Composer streaming={chat.streaming} onSend={chat.send} onStop={chat.stop} inputRef={inputRef} />
        </section>
      </div>

      <Drawer open={drawer} onOpenChange={setDrawer} title="Conversations" side="left" className="p-4">
        {list}
      </Drawer>

      <ConfirmDialog
        isOpen={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => {
          const gone = toDelete
          removeThread.mutate(gone._id)
          if (gone._id === chat.threadId) {
            chat.open(null)
            setTimeout(() => newRef.current?.focus(), 0)
          }
        }}
        title="Delete this conversation?"
        description={`"${toDelete?.title ?? ''}" and its answers will be permanently removed.`}
        confirmLabel="Delete"
      />
    </>
  )
}
