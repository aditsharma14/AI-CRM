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
export function createDemoChat({
  db,
  now,
  newId,
  errors: { badRequest, notFound, conflict, expired },
  delayMs = 25,
  deals: dealOps,
}) {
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

  // ---- the agent: one scripted move ("move deal <title> to <stage>") that becomes a confirm card, like the API's

  /** actionId -> { _id, userId, tool, summary, dealId, stageKey, state, expiresAt, result? } */
  const actions = new Map()
  const MOVE = /\bmove (?:the )?deal (.+?) to ([\w -]+?)\s*[.!?]?$/i

  /** The plan for a question the agent handles, or null (then the answer comes from the records). */
  function plan(actor, message) {
    const m = MOVE.exec(message)
    if (!m) return null
    const wanted = m[1].trim().toLowerCase()
    const deal = db.deals.find((d) => d.title.toLowerCase().includes(wanted))
    const stage = dealOps.stageByName(m[2])
    if (!deal || !stage) {
      return {
        steps: [{ name: 'search_records', status: deal ? 'ok' : 'error' }],
        text: deal
          ? `"${m[2].trim()}" is not a stage. The stages are: ${dealOps.stageLabels().join(', ')}.`
          : `I could not find a deal like "${m[1].trim()}".`,
        proposal: null,
      }
    }
    if (!dealOps.canMove(actor, deal)) {
      return {
        steps: [
          { name: 'search_records', status: 'ok' },
          { name: 'move_deal_stage', status: 'error', message: 'You can only change records you own.' },
        ],
        text: `I cannot move "${deal.title}": it is not yours.`,
        proposal: null,
      }
    }
    const action = {
      _id: newId(),
      userId: actor.id,
      tool: 'move_deal_stage',
      summary: `Move deal "${deal.title}" to ${stage.label}`,
      dealId: deal._id,
      stageKey: stage.key,
      state: 'pending',
      expiresAt: new Date(now().getTime() + 15 * 60_000).toISOString(),
    }
    actions.set(action._id, action)
    return {
      steps: [
        { name: 'search_records', status: 'ok' },
        { name: 'move_deal_stage', status: 'proposed' },
      ],
      text: `I have prepared this change: ${action.summary}. Nothing happens until you confirm it on the card.`,
      proposal: action,
    }
  }

  // What the real API shows on the card (backend agentProposalView.js): the stage a deal would move to.
  const actionDetails = (a) => [{ label: 'Stage', value: a.stageKey }]

  const actionView = (a) => ({
    id: a._id,
    tool: a.tool,
    summary: a.summary,
    details: actionDetails(a),
    state: a.state === 'pending' && new Date(a.expiresAt) <= now() ? 'expired' : a.state,
    expiresAt: a.expiresAt,
  })

  /** The action of this user, in a state that can still be answered; else the API's 404, 409 or 410. */
  function pendingAction(actor, id) {
    const a = actions.get(id)
    if (!a || a.userId !== actor.id) throw notFound('Action not found.')
    if (a.state !== 'pending')
      throw conflict(
        `This change was already ${a.state === 'rejected' ? 'rejected' : 'handled'}.`,
        'ACTION_NOT_PENDING',
      )
    if (new Date(a.expiresAt) <= now()) throw expired('This change expired. Ask again to get a new one.')
    return a
  }

  function confirm(actor, id) {
    const a = pendingAction(actor, id)
    a.state = 'confirming'
    try {
      const deal = dealOps.move(actor, a.dealId, a.stageKey)
      a.state = 'done'
      a.result = { recordType: 'deal', recordId: deal._id }
    } catch (err) {
      a.state = 'failed'
      throw err
    }
    return { ...actionView(a), result: a.result, error: null }
  }

  function reject(actor, id) {
    const a = pendingAction(actor, id)
    a.state = 'rejected'
    return { ...actionView(a), result: null, error: null }
  }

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
    const agentPlan = plan(actor, message)
    const reply = agentPlan ? { answered: true, text: agentPlan.text, citations: [] } : compose(message)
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
            for (const s of agentPlan?.steps ?? []) {
              send('step', { id: `s-${s.name}`, name: s.name, status: 'running' })
              send('step', { id: `s-${s.name}`, ...s })
            }
            if (agentPlan?.proposal) {
              const { _id, tool, summary, state, expiresAt } = agentPlan.proposal
              send('proposal', { id: _id, tool, summary, details: actionDetails(agentPlan.proposal), state, expiresAt })
            }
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
              ...(agentPlan
                ? { steps: agentPlan.steps.map((st) => ({ name: st.name, ok: st.status !== 'error' })) }
                : {}),
              ...(agentPlan?.proposal ? { proposals: [agentPlan.proposal._id] } : {}),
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
        const { feedback, proposals, ...rest } = m
        return {
          ...rest,
          ...(proposals?.length ? { actions: proposals.map((p) => actionView(actions.get(p))) } : {}),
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

  return { stream, list, read, remove, rate, unrate, confirm, reject }
}
