// A stand-in for the FastAPI AI service in tests: answers /v1/info and /v1/lead-brief, counts calls, keeps what it
// was sent (to check the bundle), and replies as `state.reply` says (default: a valid brief citing the newest item).
import http from 'node:http'

/** The AI service stand-in: counts calls, keeps what it was sent, and answers as `stub.reply` says. */
export function startAiStub() {
  const state = {
    index: new Map(),
    tombstones: new Map(),
    indexCalls: [],
    onIndex: null,
    indexStatus: 200,
    chatBodies: [],
    chatFrames: null,
    chatStatus: 200,
    chatGapMs: 0,
    chatClosed: 0,
    agentBodies: [],
    scoreBodies: [],
    scoreStatus: 200,
    scoreReply: null,
    agentReply: null,
    calls: 0,
    bodies: [],
    headers: [],
    reply: null,
    delayMs: 0,
    infoDelayMs: 0,
    aborted: 0,
  }
  const server = http.createServer((req, res) => {
    // A caller that gave up before the answer (a worker that lost its lease aborts its call).
    res.on('close', () => {
      if (!res.writableEnded) state.aborted += 1
    })
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', async () => {
      state.headers.push(req.headers)
      if (req.url === '/v1/info') {
        if (state.infoDelayMs) await new Promise((resolve) => setTimeout(resolve, state.infoDelayMs))
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify({ provider: 'fake', model: 'fake', promptVersion: 'lead-brief/1' }))
      }
      if (req.url === '/v1/score') {
        state.scoreBodies.push(JSON.parse(raw))
        if (state.scoreStatus !== 200) {
          res.writeHead(state.scoreStatus, { 'content-type': 'application/json' })
          return res.end('{}')
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(state.scoreReply ?? defaultScore()))
      }
      if (req.url === '/v1/index' || req.url === '/v1/index/delete') {
        const doc = JSON.parse(raw)
        state.indexCalls.push({ url: req.url, ...doc })
        await state.onIndex?.(doc, state.indexCalls.length)
        if (state.indexStatus !== 200) {
          res.writeHead(state.indexStatus, { 'content-type': 'application/json' })
          return res.end('{}')
        }
        const key = `${doc.orgId}/${doc.recordType}/${doc.recordId}`
        let indexed = true
        if (req.url === '/v1/index/delete') {
          state.index.delete(key)
          state.tombstones.set(key, Math.max(state.tombstones.get(key) ?? 0, doc.version))
        } else if (
          (state.index.get(key)?.version ?? -1) > doc.version ||
          (state.tombstones.get(key) ?? -1) >= doc.version
        ) {
          indexed = false // the service's version guard and its tombstone
        } else {
          state.index.set(key, doc)
        }
        res.writeHead(200, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(req.url === '/v1/index' ? { indexed, chunks: 1 } : { deleted: true }))
      }
      if (req.url === '/v1/agent/step') {
        const doc = JSON.parse(raw)
        state.agentBodies.push(doc)
        if (state.agentDelayMs) await new Promise((resolve) => setTimeout(resolve, state.agentDelayMs))
        const [status, payload] = (state.agentReply ?? defaultAgent)(doc, state.agentBodies.length)
        res.writeHead(status, { 'content-type': 'application/json' })
        return res.end(JSON.stringify(payload))
      }
      if (req.url === '/v1/chat') {
        const doc = JSON.parse(raw)
        state.chatBodies.push(doc)
        if (state.chatOpenDelayMs) await new Promise((resolve) => setTimeout(resolve, state.chatOpenDelayMs))
        if (state.chatStatus !== 200) {
          res.writeHead(state.chatStatus, { 'content-type': 'application/json' })
          return res.end(
            JSON.stringify({ error: { code: state.chatStatus === 429 ? 'RATE_LIMITED' : 'PROVIDER_ERROR' } }),
          )
        }
        res.on('close', () => {
          if (!res.writableEnded) state.chatClosed += 1
        })
        res.writeHead(200, { 'content-type': 'text/event-stream' })
        for (const [event, data] of (state.chatFrames ?? defaultChat)(doc)) {
          if (state.chatGapMs) await new Promise((resolve) => setTimeout(resolve, state.chatGapMs))
          if (res.destroyed) return
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
        }
        return res.end()
      }
      state.calls += 1
      const body = JSON.parse(raw)
      state.bodies.push(body)
      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs))
      const [status, payload] = state.reply ? state.reply(body) : [200, goodAnswer(body)]
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    })
  })
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state })))
}

export const META = {
  provider: 'fake',
  model: 'fake',
  promptVersion: 'lead-brief/1',
  inputTokens: 900,
  outputTokens: 200,
}
export function goodAnswer(body) {
  const ids = body.history.map((h) => h.id)
  return {
    brief: {
      summary: `${body.lead.name} is a ${body.lead.status} lead.`,
      nextAction: { action: 'Call to agree next steps', dueDate: body.today },
      followUpEmail: { subject: 'Following up', body: 'Hi,\n\nShall we talk this week?\n' },
      citations: ids.length ? [{ claim: 'status', sourceIds: [ids[0]] }] : [],
    },
    meta: { ...META, costUsd: 0, latencyMs: 40, firstTokenMs: 10, attempts: 1, citationsRejected: 0 },
  }
}

/** The AI service's chat stream for an answered question: two tokens, one citation, done. */
export function defaultChat() {
  return [
    ['meta', { answered: true }],
    ['token', { text: 'Acme wants a pilot ' }],
    ['token', { text: '[1].' }],
    ['citations', { citations: [{ n: 1, recordType: 'lead', recordId: 'x', title: 'x', score: 0.9 }] }],
    ['done', { answered: true, text: 'Acme wants a pilot [1].', dropped: 0 }],
  ]
}

const USAGE = { inputTokens: 10, outputTokens: 5 }

/** The agent step the AI service answers: the model asks for these tools (`calls`), run as the next step's ids. */
export const toolCalls = (calls, step = 1, usage = USAGE) => [
  200,
  {
    kind: 'tool_calls',
    calls: calls.map(([name, args], i) => ({ id: `s${step}c${i + 1}`, name, args })),
    text: '',
    dropped: 0,
    usage,
    model: 'fake',
  },
]
/** The agent step that ends the turn with an answer. */
export const answerStep = (text, usage = USAGE) => [
  200,
  { kind: 'answer', calls: [], text, dropped: 0, usage, model: 'fake' },
]
/** No tool needed: the answer comes from retrieval. */
export const defaultAgent = () => answerStep('I will look that up in your records.')

export const defaultScore = () => ({
  probability: 0.72,
  reasons: [
    { feature: 'source_referral', label: 'Came from a referral', direction: 'up' },
    { feature: 'days_since_touch', label: 'Days since the last activity or note', direction: 'down' },
  ],
  model: 'lead-score-v1',
  sha256: 'a'.repeat(64),
})
