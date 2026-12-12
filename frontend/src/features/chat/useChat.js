// The conversation state machine: send a question, stream the answer into the last message, stop, retry, open a saved
// thread. Streaming ends in exactly one of complete, aborted (Stop, or the page left: the text so far stays) or error.
// Leaving the page aborts the read, and the server keeps the partial answer.
import { useCallback, useEffect, useRef, useState } from 'react'

import { ChatStreamError, streamChat } from '../../api/chatStream.js'

let counter = 0
const nextKey = () => `m${(counter += 1)}`

/** A message as the API stores it, in the shape the UI renders. */
export function fromServer(m) {
  return {
    key: String(m._id),
    id: String(m._id),
    role: m.role,
    content: m.content ?? '',
    citations: m.citations ?? [],
    status: m.status ?? 'complete',
    answered: m.answered !== false,
    error: null,
    feedback: m.feedback ?? null,
    steps: (m.steps ?? []).map((st) => ({ name: st.name, ok: st.ok })),
    proposals: m.actions ?? [],
  }
}

const user = (content) => ({ key: nextKey(), role: 'user', content, citations: [], status: 'complete', answered: true })
const placeholder = () => ({
  key: nextKey(),
  role: 'assistant',
  content: '',
  citations: [],
  status: 'streaming',
  answered: true,
  error: null,
  feedback: null,
  steps: [],
  proposals: [],
})

/** Why a send failed, in words. A 429 carries the wait the server asked for. */
function describeFailure(err) {
  if (err instanceof ChatStreamError) {
    return { message: err.message, retryAfter: err.status === 429 ? err.retryAfter : null }
  }
  return { message: 'The connection was lost before the answer finished. Try again.', retryAfter: null }
}

/**
 * @param {{ onThread?: (id: string) => void, onSettled?: () => void }} [options]
 *   `onThread` runs when a new thread is created; `onSettled` when an answer ends, however it ends.
 */
export function useChat({ onThread, onSettled } = {}) {
  const [threadId, setThreadId] = useState(null)
  const [messages, setMessages] = useState([])
  const abortRef = useRef(null)
  const threadRef = useRef(null)
  const cbRef = useRef({ onThread, onSettled })
  useEffect(() => {
    cbRef.current = { onThread, onSettled }
  })

  const streaming = messages.at(-1)?.status === 'streaming'

  const patchLast = useCallback((patch) => {
    setMessages((list) => list.map((m, i) => (i === list.length - 1 ? { ...m, ...patch } : m)))
  }, [])

  /** Streams `text` into the last (placeholder) message; `retry` asks it again in the same thread. */
  const run = useCallback(
    async (text, { retry = false } = {}) => {
      const controller = new AbortController()
      abortRef.current = controller
      let ended = false
      try {
        for await (const { event, data } of streamChat({
          message: text,
          threadId: threadRef.current ?? undefined,
          retry,
          signal: controller.signal,
        })) {
          if (event === 'thread') {
            if (!threadRef.current) {
              threadRef.current = data.threadId
              setThreadId(data.threadId)
              cbRef.current.onThread?.(data.threadId)
            }
          } else if (event === 'token') {
            setMessages((list) =>
              list.map((m, i) => (i === list.length - 1 ? { ...m, content: m.content + data.text } : m)),
            )
          } else if (event === 'step') {
            setMessages((list) =>
              list.map((m, i) => {
                if (i !== list.length - 1) return m
                const steps = m.steps ?? []
                const at = steps.findIndex((st) => st.id === data.id)
                const next = { id: data.id, name: data.name, status: data.status, message: data.message }
                return { ...m, steps: at < 0 ? [...steps, next] : steps.map((st, n) => (n === at ? next : st)) }
              }),
            )
          } else if (event === 'proposal') {
            setMessages((list) =>
              list.map((m, i) => (i === list.length - 1 ? { ...m, proposals: [...(m.proposals ?? []), data] } : m)),
            )
          } else if (event === 'citations') {
            patchLast({ citations: data.citations ?? [] })
          } else if (event === 'done') {
            ended = true
            patchLast({ status: 'complete', answered: data.answered === true, id: data.messageId ?? undefined })
          } else if (event === 'error') {
            ended = true
            patchLast({ status: 'error', error: { message: data.message, retryAfter: null } })
          }
        }
        if (!ended) patchLast({ status: 'error', error: describeFailure(null) })
      } catch (err) {
        if (controller.signal.aborted) patchLast({ status: 'aborted' })
        else patchLast({ status: 'error', error: describeFailure(err) })
      } finally {
        if (abortRef.current === controller) abortRef.current = null
        cbRef.current.onSettled?.()
      }
    },
    [patchLast],
  )

  const send = useCallback(
    (text) => {
      const trimmed = text.trim()
      if (!trimmed || abortRef.current) return
      setMessages((list) => [...list, user(trimmed), placeholder()])
      void run(trimmed)
    },
    [run],
  )

  /** Asks the last question again, replacing the failed or stopped answer. */
  const retry = useCallback(() => {
    if (abortRef.current) return
    const question = [...messages].reverse().find((m) => m.role === 'user')
    if (!question || messages.at(-1)?.role !== 'assistant') return
    setMessages((list) => [...list.slice(0, -1), placeholder()])
    void run(question.content, { retry: true })
  }, [messages, run])

  const stop = useCallback(() => abortRef.current?.abort(), [])

  /** Opens a saved thread (or, with no id, a blank conversation). Anything still streaming is stopped first. */
  const open = useCallback((id, saved = []) => {
    abortRef.current?.abort()
    threadRef.current = id
    setThreadId(id)
    setMessages(saved.map(fromServer))
  }, [])

  /** Records a rating on a message (the server's id) so it shows without reloading the thread. */
  const setFeedback = useCallback((key, feedback) => {
    setMessages((list) => list.map((m) => (m.key === key ? { ...m, feedback } : m)))
  }, [])

  /** A card's new state (confirmed, rejected, expired, failed), so it shows without reloading the thread. */
  const setProposal = useCallback((id, patch) => {
    setMessages((list) =>
      list.map((m) =>
        m.proposals?.some((p) => p.id === id)
          ? { ...m, proposals: m.proposals.map((p) => (p.id === id ? { ...p, ...patch } : p)) }
          : m,
      ),
    )
  }, [])

  // Route change or unmount: stop reading. The server keeps what had arrived, marked aborted.
  useEffect(() => () => abortRef.current?.abort(), [])

  return { threadId, messages, streaming, send, stop, retry, open, setFeedback, setProposal }
}
