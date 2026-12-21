// Edge branches of services that no other test reached: the demo reset's timer, the readiness ping, the login counter's
// duplicate-key retry and the role guard (audit R3-07: coverage had no margin over its gate).
import mongoose from 'mongoose'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import LoginAttempt from '../src/models/LoginAttempt.js'
import SystemJob from '../src/models/SystemJob.js'
import { startDemoReset } from '../src/services/demoResetService.js'
import { countAttempt } from '../src/services/loginThrottleService.js'
import { updateMemberRole } from '../src/services/orgAdminService.js'
import { assertReady } from '../src/services/readinessService.js'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  env.demoMode = false
})

describe('startDemoReset', () => {
  const log = () => ({ info: vi.fn(), error: vi.fn() })

  it('beats every minute and stays quiet while the reset is off', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    env.demoMode = false
    const l = log()
    const onBeat = vi.fn()
    const timer = startDemoReset({ log: l, onBeat })
    await vi.advanceTimersByTimeAsync(60_000)
    await timer.stop()
    expect(onBeat).toHaveBeenCalledTimes(1)
    expect(l.info).not.toHaveBeenCalled()
    expect(l.error).not.toHaveBeenCalled()
  })

  it('logs a failed check and carries on, never throwing out of the timer', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    env.demoMode = true
    env.demoNightlyReset = true
    vi.spyOn(SystemJob, 'updateOne').mockRejectedValue(new Error('mongo went away'))
    const l = log()
    const timer = startDemoReset({ log: l })
    await vi.advanceTimersByTimeAsync(60_000)
    await timer.stop()
    expect(l.error).toHaveBeenCalledTimes(1)
  })
})

describe('assertReady', () => {
  it('is 503 when the connection is not open', async () => {
    vi.spyOn(mongoose.connection, 'readyState', 'get').mockReturnValue(0)
    await expect(assertReady()).rejects.toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' })
  })

  it('is 503 when the ping never answers, within its own timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    vi.spyOn(mongoose.connection, 'getClient').mockReturnValue({
      db: () => ({ command: () => new Promise(() => {}) }),
    })
    const pending = expect(assertReady()).rejects.toMatchObject({ status: 503 })
    await vi.advanceTimersByTimeAsync(2500)
    await pending
  })
})

describe('countAttempt', () => {
  it('retries once when two first attempts collide on the unique key, and gives up on a second failure', async () => {
    const dup = Object.assign(new Error('E11000'), { code: 11000 })
    const real = LoginAttempt.collection.findOneAndUpdate.bind(LoginAttempt.collection)
    const spy = vi.spyOn(LoginAttempt.collection, 'findOneAndUpdate')
    spy.mockRejectedValueOnce(dup).mockImplementation(real)
    expect((await countAttempt('edge:retry')).count).toBe(1)
    expect(spy).toHaveBeenCalledTimes(2)
    spy.mockReset()
    spy.mockRejectedValue(dup)
    await expect(countAttempt('edge:twice')).rejects.toBe(dup)
  })
})

describe('updateMemberRole', () => {
  it('refuses to hand out ownership before it looks at anyone', async () => {
    await expect(updateMemberRole({ id: 'a', orgId: 'b', role: 'owner' }, 'c', 'owner')).rejects.toMatchObject({
      code: 'CANNOT_ASSIGN_OWNER',
    })
  })
})
