// Saved chat feedback becomes eval cases: the question and what was cited by type, never an id, scoped to one org.
import { beforeEach, describe, expect, it } from 'vitest'

import { feedbackCases } from '../scripts/export-feedback-evals.js'
import { ChatFeedback } from '../src/models/ChatFeedback.js'
import { seedOrg } from './helpers.js'

let ctx
let other
beforeEach(async () => {
  await ChatFeedback.deleteMany({})
  ctx = await seedOrg('Fb')
  other = await seedOrg('Fb other')
})
const rate = (c, extra) => {
  const id = ctx.users.owner._id
  return ChatFeedback.create({
    orgId: c.org._id,
    userId: c.users.owner._id,
    threadId: id,
    messageId: id,
    rating: 'down',
    question: 'What did Acme say?',
    answer: 'x',
    ...extra,
  })
}

describe('feedback as eval cases', () => {
  it('exports the questions people marked wrong, with cited record types and no ids', async () => {
    const lead = ctx.users.owner._id
    await rate(ctx, {
      note: 'wrong deal',
      citedIds: [
        { recordType: 'lead', recordId: lead },
        { recordType: 'lead', recordId: lead },
      ],
    })
    const [one] = await feedbackCases({ orgId: String(ctx.org._id) })
    expect(one).toMatchObject({
      kind: 'feedback',
      q: 'What did Acme say?',
      rating: 'down',
      note: 'wrong deal',
      cited: ['lead'],
    })
    expect(JSON.stringify(one)).not.toContain(String(lead))
    expect(one.expect).toEqual({ kind: 'unreviewed' })
  })

  it('is per org, and filters by rating', async () => {
    await rate(ctx, {})
    await rate(other, { question: 'Theirs' })
    await ChatFeedback.updateMany({ orgId: ctx.org._id }, { $set: { rating: 'up' } })
    expect(await feedbackCases({ orgId: String(ctx.org._id) })).toHaveLength(0)
    expect((await feedbackCases({ orgId: String(ctx.org._id), rating: 'up' })).map((c) => c.q)).toEqual([
      'What did Acme say?',
    ])
    expect((await feedbackCases({ orgId: String(other.org._id) })).map((c) => c.q)).toEqual(['Theirs'])
  })

  it('skips feedback with no saved question', async () => {
    await rate(ctx, { question: '' })
    expect(await feedbackCases({ orgId: String(ctx.org._id) })).toEqual([])
  })
})
