// The chat page: a streamed answer with citations, Stop, retry, refusals, rate-limit waits, saved threads (open, page,
// delete with a confirm), feedback, copy, and the keyboard. Streams are served by MSW through the real fetch reader.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import { answer, frame, streamOf } from '../../../tests/sse.js'
import ChatPage from './ChatPage.jsx'

const LEAD = 'a'.repeat(24)
const GONE = 'b'.repeat(24)
const CITE = { n: 1, recordType: 'lead', recordId: LEAD, title: 'Lead Acme lead' }

/** Serves the page's reads (config, threads) and records each chat POST body. */
function serve({ aiEnabled = true, threads = [], meta = { limit: 20, hasMore: false, nextCursor: null }, chat } = {}) {
  const bodies = []
  server.use(
    http.get(`${API}/config`, () => ok({ emailEnabled: false, aiEnabled })),
    http.get(`${API}/ai/chat/threads`, () => HttpResponse.json({ success: true, data: threads, error: null, meta })),
    http.post(`${API}/ai/chat`, async ({ request }) => {
      bodies.push(await request.json())
      return chat ? chat(bodies.length) : streamOf(answer())
    }),
  )
  return bodies
}

function renderChat(role = 'member') {
  const user = userEvent.setup()
  renderWithProviders(<ChatPage />, { session: makeUser(role), route: '/chat' })
  return user
}
const composer = () => screen.findByRole('textbox', { name: 'Message' })
async function ask(user, text = 'What about Acme?') {
  await user.type(await composer(), text)
  await user.click(screen.getByRole('button', { name: 'Send' }))
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
})
afterEach(() => vi.useRealTimers())

describe('ChatPage', () => {
  it('says so, with no composer, while AI is off', async () => {
    serve({ aiEnabled: false })
    renderChat()
    expect(await screen.findByText(/AI features are turned off/i)).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'Message' })).toBeNull()
  })

  it('streams the answer into one message and shows citation chips that link to the record', async () => {
    const bodies = serve({
      chat: () => streamOf(answer({ tokens: ['Acme wants ', 'a pilot [1].'], citations: [CITE] })),
    })
    const user = renderChat()
    await ask(user)
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    await waitFor(() => expect(reply).toHaveTextContent('Acme wants a pilot [1].'))
    expect(within(reply).getByRole('link', { name: /\[1\] Lead Acme lead/ })).toHaveAttribute('href', `/leads/${LEAD}`)
    expect(bodies).toEqual([{ message: 'What about Acme?' }])
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
  })

  it("shows the agent's steps and a confirm card; Confirm answers it, and a reload shows its state", async () => {
    const confirmed = []
    server.use(
      http.post(`${API}/ai/agent/actions/act-1/confirm`, () => {
        confirmed.push(true)
        return ok({ id: 'act-1', state: 'done' })
      }),
    )
    serve({
      chat: () =>
        streamOf([
          frame('thread', { threadId: 't1' }),
          frame('step', { id: 's1c1', name: 'search_records', status: 'ok' }),
          frame('step', { id: 's2c1', name: 'move_deal_stage', status: 'proposed' }),
          frame('proposal', {
            id: 'act-1',
            tool: 'move_deal_stage',
            summary: 'Move deal "Big" to Won',
            state: 'pending',
          }),
          frame('token', { text: 'Prepared.' }),
          frame('done', { messageId: 'm-1', answered: true }),
        ]),
    })
    const user = renderChat()
    await ask(user, 'move deal Big to won')
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    expect(await within(reply).findByText('Searched your records')).toBeInTheDocument()
    expect(within(reply).getByText('Prepared a stage change')).toBeInTheDocument()
    expect(within(reply).getByText('Move deal "Big" to Won')).toBeInTheDocument()
    expect(confirmed).toEqual([])
    await user.click(within(reply).getByRole('button', { name: 'Confirm' }))
    expect(await within(reply).findByText('Done')).toBeInTheDocument()
    expect(within(reply).queryByRole('button', { name: 'Confirm' })).toBeNull()
    expect(confirmed).toHaveLength(1)
  })

  it('announces politely once, not per token: the live region holds status, then the finished answer', async () => {
    let release
    const gate = new Promise((resolve) => (release = resolve))
    serve({
      chat: () =>
        streamOf(
          [
            frame('thread', { threadId: 't1' }),
            frame('token', { text: 'Part one. ' }),
            frame('token', { text: 'Part two.' }),
            frame('done', { messageId: 'm-1', answered: true }),
          ],
          { holdAfter: 2, gate },
        ),
    })
    const user = renderChat()
    await ask(user)
    const live = await screen.findByRole('status')
    expect(live).toHaveAttribute('aria-live', 'polite')
    await waitFor(() => expect(live).toHaveTextContent('Answering'))
    await screen.findByText('Part one.')
    expect(live).not.toHaveTextContent('Part one.')
    release()
    await waitFor(() => expect(live).toHaveTextContent('Part one. Part two.'))
    expect(screen.getByRole('article', { name: 'Assistant answer' })).not.toHaveAttribute('aria-live')
  })

  it('Enter sends; Shift+Enter adds a line and sends nothing', async () => {
    const bodies = serve()
    const user = renderChat()
    const box = await composer()
    await user.type(box, 'line one{Shift>}{Enter}{/Shift}line two')
    expect(box).toHaveValue('line one\nline two')
    expect(bodies).toHaveLength(0)
    await user.keyboard('{Enter}')
    await waitFor(() => expect(bodies).toEqual([{ message: 'line one\nline two' }]))
  })

  it('Stop aborts the stream and shows the partial answer as stopped', async () => {
    let release
    const gate = new Promise((resolve) => (release = resolve))
    serve({
      chat: () =>
        streamOf(
          [
            frame('thread', { threadId: 't1' }),
            frame('token', { text: 'Half an ans' }),
            frame('token', { text: 'wer' }),
          ],
          { holdAfter: 2, gate },
        ),
    })
    const user = renderChat()
    await ask(user)
    await screen.findByText(/Half an ans/)
    await user.click(screen.getByRole('button', { name: 'Stop' }))
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    await waitFor(() => expect(within(reply).getByText('Stopped')).toBeInTheDocument())
    expect(reply).toHaveTextContent('Half an ans')
    expect(reply).not.toHaveTextContent('Half an answer')
    expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
    release()
  })

  it('an error frame keeps the partial text, says so, and Try again asks the same question once more', async () => {
    const bodies = serve({
      chat: (n) =>
        streamOf(
          n === 1
            ? [
                frame('thread', { threadId: 't1' }),
                frame('token', { text: 'Starting' }),
                frame('error', { code: 'AI_UNAVAILABLE', message: 'The AI could not finish this answer.' }),
              ]
            : answer({ tokens: ['Second try worked.'] }),
        ),
    })
    const user = renderChat()
    await ask(user, 'Tell me')
    expect(await screen.findByRole('alert')).toHaveTextContent('The AI could not finish this answer.')
    expect(screen.getByText('Starting')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() =>
      expect(screen.getByRole('article', { name: 'Assistant answer' })).toHaveTextContent('Second try worked.'),
    )
    expect(screen.queryByRole('alert')).toBeNull()
    expect(bodies.map((b) => b.message)).toEqual(['Tell me', 'Tell me'])
    expect(bodies[1].threadId).toBe('t1')
    // Tells the server this is the same question again, so it is not saved (or sent as history) twice.
    expect(bodies[0]).not.toHaveProperty('retry')
    expect(bodies[1].retry).toBe(true)
    expect(screen.getAllByText('Tell me')).toHaveLength(1)
  })

  it('a 429 shows the wait from Retry-After and holds Try again until it has passed', async () => {
    serve({
      chat: () =>
        HttpResponse.json(
          {
            success: false,
            data: null,
            error: { code: 'AI_RATE_LIMITED', message: 'You have sent 30 chat messages this hour.' },
            meta: null,
          },
          { status: 429, headers: { 'Retry-After': '125' } },
        ),
    })
    const user = renderChat()
    await ask(user)
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('You have sent 30 chat messages this hour.')
    expect(alert).toHaveTextContent(/about 3 minutes/i)
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled()
  })

  it('a refusal ("I don\'t know") is styled and labelled apart from an answer', async () => {
    serve({ chat: () => streamOf(answer({ tokens: ["I don't know."], answered: false })) })
    const user = renderChat()
    await ask(user, 'Weather?')
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    await waitFor(() => expect(within(reply).getByText('Not found in your records')).toBeInTheDocument())
    expect(reply).toHaveAttribute('data-refusal', 'true')
  })

  it('renders no chip for a citation it cannot place (an unknown record type)', async () => {
    serve({
      chat: () =>
        streamOf(answer({ citations: [CITE, { n: 2, recordType: 'spaceship', recordId: LEAD, title: 'Spoof' }] })),
    })
    const user = renderChat()
    await ask(user)
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    await within(reply).findByRole('link', { name: /Lead Acme lead/ })
    expect(within(reply).queryByText(/Spoof/)).toBeNull()
  })

  it.each([
    ['lead', `/leads/${LEAD}`],
    ['deal', `/deals?open=${LEAD}`],
    ['contact', `/contacts?open=${LEAD}`],
    ['company', `/companies?open=${LEAD}`],
  ])('a %s chip opens the cited record', async (recordType, href) => {
    const cite = { n: 1, recordType, recordId: LEAD, title: `Cited ${recordType}` }
    serve({ chat: () => streamOf(answer({ citations: [cite] })) })
    const user = renderChat()
    await ask(user)
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    expect(await within(reply).findByRole('link', { name: /Cited/ })).toHaveAttribute('href', href)
  })

  it('Copy answer puts the text on the clipboard', async () => {
    serve({ chat: () => streamOf(answer({ tokens: ['Copy me.'] })) })
    const user = renderChat()
    const write = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
    await ask(user)
    await user.click(await screen.findByRole('button', { name: 'Copy answer' }))
    expect(write).toHaveBeenCalledWith('Copy me.')
  })

  it('leaving the page aborts the read', async () => {
    let aborted = false
    server.use(
      http.get(`${API}/config`, () => ok({ emailEnabled: false, aiEnabled: true })),
      http.get(`${API}/ai/chat/threads`, () =>
        HttpResponse.json({
          success: true,
          data: [],
          error: null,
          meta: { limit: 20, hasMore: false, nextCursor: null },
        }),
      ),
      http.post(`${API}/ai/chat`, ({ request }) => {
        request.signal.addEventListener('abort', () => (aborted = true))
        return streamOf(
          [frame('thread', { threadId: 't1' }), frame('token', { text: 'x' }), frame('token', { text: 'y' })],
          { holdAfter: 2, gate: new Promise(() => {}) },
        )
      }),
    )
    const user = userEvent.setup()
    const view = renderWithProviders(<ChatPage />, { session: makeUser('member'), route: '/chat' })
    await user.type(await composer(), 'hi')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await screen.findByText('x')
    view.unmount()
    await waitFor(() => expect(aborted).toBe(true))
  })
})

describe('threads', () => {
  const THREADS = [
    { _id: 't1', title: 'Acme status', updatedAt: '2026-12-10T10:00:00Z' },
    { _id: 't2', title: 'Renewals', updatedAt: '2026-12-09T10:00:00Z' },
  ]
  const saved = {
    thread: THREADS[0],
    messages: [
      { _id: 'u1', role: 'user', content: 'What about Acme?', citations: [], status: 'complete', answered: true },
      {
        _id: 'a1',
        role: 'assistant',
        content: 'They want a pilot [1] [2].',
        citations: [
          { ...CITE, gone: false },
          { n: 2, recordType: 'lead', recordId: GONE, title: 'Lead Old', gone: true },
        ],
        status: 'complete',
        answered: true,
        feedback: { rating: 'up', note: '' },
      },
    ],
  }

  it('lists the caller’s threads, opens one with its messages, and shows a deleted record as gone, not a link', async () => {
    serve({ threads: THREADS })
    server.use(http.get(`${API}/ai/chat/threads/t1`, () => ok(saved)))
    const user = renderChat()
    await user.click(await screen.findByRole('button', { name: 'Acme status' }))
    const reply = await screen.findByRole('article', { name: 'Assistant answer' })
    expect(reply).toHaveTextContent('They want a pilot [1] [2].')
    expect(within(reply).getByRole('link', { name: /Lead Acme lead/ })).toBeInTheDocument()
    expect(within(reply).queryByRole('link', { name: /Lead Old/ })).toBeNull()
    expect(within(reply).getByText(/record no longer exists/i)).toBeInTheDocument()
    expect(within(reply).getByRole('button', { name: 'Good answer' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('pages the list: Show more follows the cursor', async () => {
    const cursors = []
    server.use(
      http.get(`${API}/config`, () => ok({ emailEnabled: false, aiEnabled: true })),
      http.get(`${API}/ai/chat/threads`, ({ request }) => {
        const cursor = new URL(request.url).searchParams.get('cursor')
        cursors.push(cursor)
        return cursor
          ? HttpResponse.json({
              success: true,
              data: [THREADS[1]],
              error: null,
              meta: { limit: 20, hasMore: false, nextCursor: null },
            })
          : HttpResponse.json({
              success: true,
              data: [THREADS[0]],
              error: null,
              meta: { limit: 20, hasMore: true, nextCursor: 'CUR' },
            })
      }),
    )
    const user = renderChat()
    await screen.findByRole('button', { name: 'Acme status' })
    await user.click(screen.getByRole('button', { name: 'Show more' }))
    expect(await screen.findByRole('button', { name: 'Renewals' })).toBeInTheDocument()
    expect(cursors).toEqual([null, 'CUR'])
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('delete asks first; confirming removes the thread from the list at once', async () => {
    const rows = [...THREADS]
    serve({ threads: rows })
    let deleted = null
    server.use(
      http.delete(`${API}/ai/chat/threads/:id`, ({ params }) => {
        deleted = params.id
        rows.splice(0, rows.length, ...rows.filter((t) => t._id !== params.id))
        return ok({ deleted: true })
      }),
    )
    const user = renderChat()
    await user.click(await screen.findByRole('button', { name: 'Delete conversation "Renewals"' }))
    expect(deleted).toBeNull()
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Renewals' })).toBeNull())
    await waitFor(() => expect(deleted).toBe('t2'))
    expect(screen.getByRole('button', { name: 'Acme status' })).toBeInTheDocument()
  }, 20_000)

  it('a failed delete puts the thread back', async () => {
    serve({ threads: THREADS })
    server.use(http.delete(`${API}/ai/chat/threads/:id`, () => fail(500, 'INTERNAL_ERROR', 'Boom.')))
    const user = renderChat()
    await user.click(await screen.findByRole('button', { name: 'Delete conversation "Renewals"' }))
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }))
    expect(await screen.findByRole('button', { name: 'Renewals' })).toBeInTheDocument()
  })

  it('New chat clears the conversation', async () => {
    serve({ threads: THREADS })
    server.use(http.get(`${API}/ai/chat/threads/t1`, () => ok(saved)))
    const user = renderChat()
    await user.click(await screen.findByRole('button', { name: 'Acme status' }))
    await screen.findByRole('article', { name: 'Assistant answer' })
    await user.click(screen.getByRole('button', { name: 'New chat' }))
    expect(screen.queryByRole('article', { name: 'Assistant answer' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  })
})

describe('feedback', () => {
  const rated = []
  beforeEach(() => {
    rated.length = 0
    server.use(
      http.post(`${API}/ai/chat/messages/:id/feedback`, async ({ params, request }) => {
        rated.push(['POST', params.id, await request.json()])
        return ok({ rating: 'up', note: '' })
      }),
      http.delete(`${API}/ai/chat/messages/:id/feedback`, ({ params }) => {
        rated.push(['DELETE', params.id])
        return ok({ deleted: true })
      }),
    )
  })

  it('thumbs up saves at once; the same thumb again takes it back', async () => {
    serve()
    const user = renderChat()
    await ask(user)
    const up = await screen.findByRole('button', { name: 'Good answer' })
    await user.click(up)
    expect(up).toHaveAttribute('aria-pressed', 'true')
    await waitFor(() => expect(rated).toEqual([['POST', 'm-1', { rating: 'up' }]]))
    await user.click(up)
    expect(up).toHaveAttribute('aria-pressed', 'false')
    await waitFor(() => expect(rated.at(-1)).toEqual(['DELETE', 'm-1']))
  })

  it('thumbs down offers a note, and sending it replaces the rating with the note', async () => {
    serve()
    const user = renderChat()
    await ask(user)
    await user.click(await screen.findByRole('button', { name: 'Bad answer' }))
    await user.type(await screen.findByRole('textbox', { name: 'What was wrong? (optional)' }), 'Wrong deal')
    await user.click(screen.getByRole('button', { name: 'Send feedback' }))
    await waitFor(() => expect(rated.at(-1)).toEqual(['POST', 'm-1', { rating: 'down', note: 'Wrong deal' }]))
  })

  it('a failed save puts the thumb back and says so', async () => {
    serve()
    server.use(http.post(`${API}/ai/chat/messages/:id/feedback`, () => fail(500, 'INTERNAL_ERROR', 'Boom.')))
    const user = renderChat()
    await ask(user)
    const up = await screen.findByRole('button', { name: 'Good answer' })
    await user.click(up)
    await waitFor(() => expect(up).toHaveAttribute('aria-pressed', 'false'))
    expect(await screen.findByText(/could not save your feedback/i)).toBeInTheDocument()
  })

  it('there is no rating on the user’s own message', async () => {
    serve()
    const user = renderChat()
    await ask(user)
    await screen.findByRole('button', { name: 'Good answer' })
    expect(screen.getAllByRole('button', { name: 'Good answer' })).toHaveLength(1)
  })
})
