// @ts-check
// A streamed text/event-stream answer for MSW handlers: frames in order, optionally held back one by one by `gate`.
import { HttpResponse } from 'msw'

const enc = new TextEncoder()

/**
 * @param {string} event
 * @param {unknown} data
 */
export const frame = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`

/**
 * @param {string[]} chunks
 * @param {{ holdAfter?: number, gate?: Promise<unknown> }} [options] After `holdAfter` chunks the stream waits for `gate`.
 */
export function streamOf(chunks, { holdAfter = 0, gate } = {}) {
  return new HttpResponse(
    new ReadableStream({
      async start(controller) {
        for (const [i, chunk] of chunks.entries()) {
          if (gate && i === holdAfter) await gate
          controller.enqueue(enc.encode(chunk))
        }
        controller.close()
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } },
  )
}

/**
 * A whole answer: thread, tokens, optional citations, done.
 * @param {{ threadId?: string, tokens?: string[], citations?: unknown[], answered?: boolean, messageId?: string }} [options]
 */
export function answer({ threadId = 't1', tokens = ['Hello'], citations, answered = true, messageId = 'm-1' } = {}) {
  return [
    frame('thread', { threadId }),
    ...tokens.map((text) => frame('token', { text })),
    ...(citations ? [frame('citations', { citations })] : []),
    frame('done', { messageId, answered }),
  ]
}
