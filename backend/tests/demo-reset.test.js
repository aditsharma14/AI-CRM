// The nightly reset (ADR 0032): at 03:00 India time (21:30 UTC) the worker rebuilds the demo data. It runs once a day, one
// worker wins when several are due at once, and never in a deployment that is not in demo mode.
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import SystemJob from '../src/models/SystemJob.js'
import { lastResetDue, runDemoResetIfDue } from '../src/services/demoResetService.js'

const at = (iso) => new Date(iso)

describe('when the reset is due', () => {
  it('03:00 India time is 21:30 UTC the evening before', () => {
    // Just before 21:30 UTC: the previous day's slot is the latest one.
    expect(lastResetDue(at('2026-12-19T21:29:59.000Z')).toISOString()).toBe('2026-12-18T21:30:00.000Z')
    expect(lastResetDue(at('2026-12-19T21:30:00.000Z')).toISOString()).toBe('2026-12-19T21:30:00.000Z')
    expect(lastResetDue(at('2026-12-20T05:00:00.000Z')).toISOString()).toBe('2026-12-19T21:30:00.000Z')
  })
})

describe('runDemoResetIfDue', () => {
  const run = vi.fn(async () => {})
  beforeEach(async () => {
    await SystemJob.deleteMany({})
    run.mockClear()
    env.demoMode = true
    env.demoNightlyReset = true
  })

  it('does nothing outside demo mode, or with the nightly reset switched off', async () => {
    env.demoMode = false
    expect(await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })).toBe('off')
    env.demoMode = true
    env.demoNightlyReset = false
    expect(await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })).toBe('off')
    expect(run).not.toHaveBeenCalled()
  })

  it('the first call only records the slot (a worker restart must not wipe the data), then waits for the next one', async () => {
    expect(await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })).toBe('not-due')
    expect(await runDemoResetIfDue({ now: at('2026-12-20T10:00:00Z'), run })).toBe('not-due')
    expect(run).not.toHaveBeenCalled()
  })

  it('runs once when the next 21:30 UTC passes, and not again the same day', async () => {
    await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })
    expect(await runDemoResetIfDue({ now: at('2026-12-20T21:31:00Z'), run })).toBe('ran')
    expect(await runDemoResetIfDue({ now: at('2026-12-20T21:45:00Z'), run })).toBe('not-due')
    expect(run).toHaveBeenCalledTimes(1)
    expect(await runDemoResetIfDue({ now: at('2026-12-21T21:30:30Z'), run })).toBe('ran')
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('several workers due at the same moment: exactly one runs it', async () => {
    await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })
    const slow = vi.fn(() => new Promise((resolve) => setTimeout(resolve, 100)))
    const results = await Promise.all(
      Array.from({ length: 5 }, () => runDemoResetIfDue({ now: at('2026-12-20T21:31:00Z'), run: slow })),
    )
    expect(results.filter((r) => r === 'ran')).toHaveLength(1)
    expect(slow).toHaveBeenCalledTimes(1)
  })

  it('a failed reset is tried again on the next call (the slot is not marked done)', async () => {
    await runDemoResetIfDue({ now: at('2026-12-19T22:00:00Z'), run })
    const broken = vi.fn(async () => {
      throw new Error('seed failed')
    })
    await expect(runDemoResetIfDue({ now: at('2026-12-20T21:31:00Z'), run: broken })).rejects.toThrow('seed failed')
    expect(await runDemoResetIfDue({ now: at('2026-12-20T21:32:00Z'), run })).toBe('ran')
  })
})
