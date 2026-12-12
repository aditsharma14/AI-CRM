// The demo's chat: threads, feedback and a canned, streamed answer built from the demo's own seed records. It is not a
// model: the words of the question are matched against names and titles, and the answer says what those records say,
// citing them. A question that matches nothing is refused ("I don't know"), as the real one does. Frame names and shapes
// are pinned by contracts/chat-stream.json (src/demo/contract.test.js).
import { HttpResponse } from 'msw'

const STOP = new Set(
  'the and for what who which with that this have has about from are was were does did how our your its any all not you can tell show give let know'.split(
    ' ',
  ),
)
const TITLE_MAX = 60

/** The same title rule as backend/src/services/chatService.js::threadTitle. */
export function threadTitle(message) {
  const flat = message.replace(/\s+/g, ' ').trim()
  if (flat.length <= TITLE_MAX) return flat
  const cut = flat.slice(0, TITLE_MAX)
  const word = cut.lastIndexOf(' ')
  return `${(word > TITLE_MAX / 2 ? cut.slice(0, word) : cut).trimEnd()}…`
}

const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * @param {{ db: any, now: () => Date, newId: () => string, errors: { badRequest: Function, notFound: Function }, delayMs?: number }} options
 */
export function createDemoChat({ db, now, newId, errors: { badRequest, notFound }, delayMs = 25 }) {
  /** userId -> threads, each { _id, title, updatedAt, messages: [] } (private to the user, as in the real API) */
  const threadsOf = new Map()
  const mine = (userId) => threadsOf.get(userId) ?? threadsOf.set(userId, []).get(userId)
  const findThread = (userId, id) => mine(userId).find((t) => t._id === id) ?? null

  /** Records whose name or title shares a word with the question, best first. */
  function retrieve(question) {
    const words = [...new Set(question.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter((w) => !STOP.has(w))
    const candidates = [
      ...db.leads.map((r) => ({
        recordType: 'lead',
        r,
        name: r.name,
        fact: `${r.name} is a lead with status ${r.status}.`,
      })),
      ...db.deals.map((r) => ({
        recordType: 'deal',
        r,
        name: r.title,
        fact: `${r.title} is a deal in the ${r.stage} stage.`,
      })),
      ...db.contacts.map((r) => ({ recordType: 'contact', r, name: r.name, fact: `${r.name} is a contact.` })),
      ...db.companies.map((r) => ({
        recordType: 'company',
        r,
        name: r.name,
        fact: `${r.name} is one of your companies.`,
      })),
    ]
    return candidates
      .map((c) => ({ ...c, hits: words.filter((w) => c.name.toLowerCase().includes(w)).length }))
      .filter((c) => c.hits > 0)
      .sort((a, b) => b.hits - a.hits)
      .slice(0, 3)
  }

  const label = { lead: 'Lead', deal: 'Deal', contact: 'Contact', company: 'Company' }

  /** The canned answer: its words, whether it answers, and what it cites. */
  function compose(question) {
    const found = retrieve(question)
    if (found.length === 0)
      return { answered: false, text: "I don't know. I could not find that in your records.", citations: [] }
    const text = `From your records: ${found.map((c, i) => `${c.fact} [${i + 1}]`).join(' ')}`
    const citations = found.map((c, i) => ({
      n: i + 1,
      recordType: c.recordType,
      recordId: c.r._id,
      title: `${label[c.recordType]} ${c.name}`,
    }))
    return { answered: true, text, citations }
  }

  const exists = (c) =>
    ({ lead: db.leads, deal: db.deals, contact: db.contacts, company: db.companies, note: db.notes })[
      c.recordType
    ]?.some((r) => r._id === c.recordId) ?? false

  /** The streamed POST /ai/chat answer. Throws ApiError-shaped errors before the first byte. */
  function stream(actor, body, signal) {
    const keys = Object.keys(body ?? {})
    const extra = keys.find((k) => k !== 'message' && k !== 'threadId' && k !== 'retry')
    if (extra) throw badRequest(`Unrecognized key: "${extra}"`)
    const message = typeof body?.message === 'string' ? body.message.trim() : ''
    if (!message || message.length > 2000) throw badRequest('message: must be 1 to 2000 characters')
    let thread = body.threadId ? findThread(actor.id, body.threadId) : null
    if (body.threadId && !thread) throw notFound('Thread not found.')
    if (!thread) {
      thread = { _id: newId(), title: threadTitle(message), updatedAt: now().toISOString(), messages: [] }
      mine(actor.id).unshift(thread)
    }
    const target = thread
    const at = now().toISOString()
    // A retry of the last question (its answer failed or was stopped): the question stays, the failed answer goes.
    const [last, asked] = target.messages.slice(-2).reverse()
    const retried =
      body.retry === true &&
      last?.role === 'assistant' &&
      last.status !== 'complete' &&
      asked?.role === 'user' &&
      asked.content === message
    if (retried) target.messages.pop()
    else
      target.messages.push({
        _id: newId(),
        role: 'user',
        content: message,
        citations: [],
        status: 'complete',
        answered: true,
        createdAt: at,
      })
    const reply = compose(message)
    const words = reply.text.split(/(?<=\s)/)
    const enc = new TextEncoder()

    return new HttpResponse(
      new ReadableStream({
        async start(controller) {
          const send = (event, data) => controller.enqueue(enc.encode(frame(event, data)))
          let text = ''
          let status = 'aborted'
          try {
            send('thread', { threadId: target._id })
            send('meta', {
              answered: reply.answered,
              promptVersion: 'rag/1',
              ...(reply.answered ? { model: 'fake' } : {}),
            })
            for (const word of words) {
              if (signal.aborted) return
              if (delayMs) await sleep(delayMs)
              if (signal.aborted) return
              text += word
              send('token', { text: word })
            }
            if (reply.citations.length) send('citations', { citations: reply.citations })
            status = 'complete'
          } finally {
            const id = newId()
            target.messages.push({
              _id: id,
              role: 'assistant',
              content: text,
              citations: status === 'complete' ? reply.citations : [],
              status,
              answered: status === 'complete' && reply.answered,
              createdAt: now().toISOString(),
              feedback: null,
            })
            target.updatedAt = now().toISOString()
            if (status === 'complete') {
              send('done', { messageId: id, answered: reply.answered })
              controller.close()
            }
          }
        },
      }),
      { headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store' } },
    )
  }

  /** One page of the caller's threads, newest first. The cursor is an opaque offset. */
  function list(actor, url) {
    const limit = Number(url.searchParams.get('limit') ?? 20)
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw badRequest('limit: must be 1 to 100')
    const cursor = url.searchParams.get('cursor')
    let start = 0
    if (cursor) {
      start = Number.parseInt(atob(cursor), 10)
      if (!Number.isInteger(start) || start < 0)
        throw badRequest('cursor: not a cursor from this list.', 'INVALID_CURSOR')
    }
    const all = [...mine(actor.id)].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1))
    const items = all.slice(start, start + limit).map(({ _id, title, updatedAt }) => ({ _id, title, updatedAt }))
    const hasMore = start + limit < all.length
    return { items, meta: { limit, hasMore, nextCursor: hasMore ? btoa(String(start + limit)) : null } }
  }

  function read(actor, id) {
    const thread = findThread(actor.id, id)
    if (!thread) throw notFound('Thread not found.')
    return {
      thread: { _id: thread._id, title: thread.title, updatedAt: thread.updatedAt },
      messages: thread.messages.map((m) => {
        const { feedback, ...rest } = m
        return {
          ...rest,
          citations: m.citations.map((c) => ({ ...c, gone: !exists(c) })),
          ...(feedback ? { feedback } : {}),
        }
      }),
    }
  }

  function remove(actor, id) {
    const threads = mine(actor.id)
    const at = threads.findIndex((t) => t._id === id)
    if (at === -1) throw notFound('Thread not found.')
    threads.splice(at, 1)
  }

  function ownAnswer(actor, messageId) {
    for (const thread of mine(actor.id)) {
      const message = thread.messages.find((m) => m._id === messageId && m.role === 'assistant')
      if (message) return message
    }
    throw notFound('Answer not found.')
  }

  function rate(actor, messageId, body) {
    const extra = Object.keys(body ?? {}).find((k) => k !== 'rating' && k !== 'note')
    if (extra) throw badRequest(`Unrecognized key: "${extra}"`)
    if (body?.rating !== 'up' && body?.rating !== 'down')
      throw badRequest('rating: Invalid option: expected one of "up"|"down"')
    const note = typeof body.note === 'string' ? body.note.trim() : ''
    if (note.length > 500) throw badRequest('note: Too big: expected string to have <=500 characters')
    const message = ownAnswer(actor, messageId)
    message.feedback = { rating: body.rating, note }
    return { rating: body.rating, note }
  }

  function unrate(actor, messageId) {
    ownAnswer(actor, messageId).feedback = null
  }

  return { stream, list, read, remove, rate, unrate }
}
