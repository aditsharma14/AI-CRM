// Confirming and rejecting an agent proposal below the routes: who may touch an action, what each refusal says, and what
// the rows look like after. Written for the stage 7 mutation survivors of agentConfirmService.js (ownership, tenancy).
import { describe, expect, it } from 'vitest'

import AgentAction from '../src/models/AgentAction.js'
import { Lead } from '../src/models/CRM.js'
import Note from '../src/models/Note.js'
import { confirm, reject } from '../src/services/agentConfirmService.js'
import { seedOrg } from './helpers.js'

const actor = (ctx, role = 'owner') => ({ id: String(ctx.users[role]._id), orgId: String(ctx.org._id), role })
async function propose(ctx, over = {}) {
  const lead = await Lead.create({ orgId: ctx.org._id, name: 'Acme', ownerId: ctx.users.owner._id })
  return AgentAction.create({
    orgId: ctx.org._id,
    userId: ctx.users.owner._id,
    tool: 'create_note',
    args: { entityType: 'lead', entityId: String(lead._id), body: 'Called' },
    summary: 'Add a note',
    expiresAt: new Date(Date.now() + 600_000),
    ...over,
  })
}
const row = (a) => AgentAction.findById(a._id).lean()

describe('a proposal belongs to the user who got it, in their org', () => {
  it("an unknown id, another user's and another org's are all the same 404, and nothing is touched", async () => {
    const mine = await seedOrg('Agent mine')
    const theirs = await seedOrg('Agent theirs')
    const action = await propose(mine)
    const cases = [
      [actor(mine), '64b7f0f0f0f0f0f0f0f0f0f0'],
      [actor(mine, 'admin'), String(action._id)],
      [actor(theirs), String(action._id)],
    ]
    for (const [who, id] of cases) {
      for (const run of [confirm, reject]) {
        const err = await run(who, id).catch((e) => e)
        expect(err).toMatchObject({ status: 404, code: 'NOT_FOUND', message: 'Action not found.' })
      }
    }
    expect((await row(action)).state).toBe('pending')
    expect(await Note.countDocuments({ orgId: mine.org._id })).toBe(0)
  })
})

describe('what a refusal says, and what it leaves', () => {
  it('an expired proposal: 410 in words, and it is not run', async () => {
    const ctx = await seedOrg('Agent expired')
    const action = await propose(ctx, { expiresAt: new Date(Date.now() - 1000) })
    for (const run of [confirm, reject])
      expect(await run(actor(ctx), String(action._id)).catch((e) => e)).toMatchObject({
        status: 410,
        code: 'ACTION_EXPIRED',
        message: 'This change expired. Ask again to get a new one.',
      })
    expect(await Note.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })

  it('a rejected proposal says rejected; a done or failed one says handled', async () => {
    const ctx = await seedOrg('Agent resolved')
    for (const [state, word] of [
      ['rejected', 'rejected'],
      ['done', 'handled'],
      ['failed', 'handled'],
    ]) {
      const action = await propose(ctx, { state })
      for (const run of [confirm, reject])
        expect(await run(actor(ctx), String(action._id)).catch((e) => e)).toMatchObject({
          status: 409,
          code: 'ACTION_NOT_PENDING',
          message: `This change was already ${word}.`,
        })
    }
  })

  it('one left in confirming by older code is settled as failed (only that one) and never run', async () => {
    const ctx = await seedOrg('Agent interrupted')
    // The bystander first: an update that lost its filter would hit the first row of the collection.
    const bystander = await propose(ctx, { state: 'confirming' })
    const stuck = await propose(ctx, { state: 'confirming' })
    const err = await confirm(actor(ctx), String(stuck._id)).catch((e) => e)
    expect(err).toMatchObject({
      status: 409,
      code: 'ACTION_NOT_PENDING',
      message: 'This change was interrupted. Check the record before trying again.',
    })
    const after = await row(stuck)
    expect(after.state).toBe('failed')
    expect(after.error).toEqual({
      code: 'ACTION_INTERRUPTED',
      message: 'This change was interrupted. Check the record before trying again.',
    })
    expect(after.resolvedAt).toBeTruthy()
    expect((await row(bystander)).state).toBe('confirming')
    expect(await Note.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })

  it('a business refusal rolls the write back and closes the action as failed, with the code and message', async () => {
    const ctx = await seedOrg('Agent refused')
    const bystander = await propose(ctx)
    const action = await propose(ctx, { args: { entityType: 'lead', entityId: '64b7f0f0f0f0f0f0f0f0f0f0', body: 'x' } })
    const err = await confirm(actor(ctx), String(action._id)).catch((e) => e)
    expect(err.status).toBeLessThan(500)
    const after = await row(action)
    expect(after.state).toBe('failed')
    expect(after.error).toEqual({ code: err.code, message: err.message })
    expect(after.resolvedAt).toBeTruthy()
    expect((await row(bystander)).state).toBe('pending')
    expect(await Note.countDocuments({ orgId: ctx.org._id })).toBe(0)
  })
})

describe('what a resolved proposal looks like', () => {
  it('reject: state, a resolved time and no result or error', async () => {
    const ctx = await seedOrg('Agent reject')
    const action = await propose(ctx)
    const out = await reject(actor(ctx), String(action._id))
    expect(out).toMatchObject({
      id: String(action._id),
      tool: 'create_note',
      summary: 'Add a note',
      state: 'rejected',
      result: null,
      error: null,
    })
    expect((await row(action)).resolvedAt).toBeTruthy()
  })

  it('confirm: done, the record it made, a resolved time, no error', async () => {
    const ctx = await seedOrg('Agent confirm')
    const action = await propose(ctx)
    const out = await confirm(actor(ctx), String(action._id))
    expect(out).toMatchObject({
      state: 'done',
      error: null,
      result: { recordType: expect.any(String), recordId: expect.any(String) },
    })
    expect((await row(action)).resolvedAt).toBeTruthy()
    expect(await Note.countDocuments({ orgId: ctx.org._id })).toBe(1)
    expect(await confirm(actor(ctx), String(action._id)).catch((e) => e)).toMatchObject({ status: 409 })
  })
})
