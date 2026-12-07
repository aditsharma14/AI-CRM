// preloadOverlays: one import however often it is asked for; idle scheduling with and without requestIdleCallback.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const loaded = vi.hoisted(() => vi.fn())
/** A fresh copy of the module, so its "already started" memory is empty. */
async function fresh() {
  vi.resetModules()
  loaded.mockClear()
  // doMock again each time: a mock factory's result is cached across resetModules, and this counts its runs.
  vi.doMock('./ShellOverlays.jsx', () => {
    loaded()
    return {}
  })
  return import('./preloadOverlays.js')
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  delete window.requestIdleCallback
  delete window.cancelIdleCallback
})

describe('preloadOverlays', () => {
  it('imports the overlays chunk once, however often it is called', async () => {
    const { preloadOverlays } = await fresh()
    expect(loaded).not.toHaveBeenCalled()
    await Promise.all([preloadOverlays(), preloadOverlays(), preloadOverlays()])
    expect(loaded).toHaveBeenCalledTimes(1)
  })
})

describe('preloadOnIdle', () => {
  it('uses requestIdleCallback when the browser has it, and can cancel', async () => {
    const { preloadOnIdle } = await fresh()
    let run
    window.requestIdleCallback = vi.fn((cb) => {
      run = cb
      return 7
    })
    window.cancelIdleCallback = vi.fn()
    const cancel = preloadOnIdle()
    expect(window.requestIdleCallback).toHaveBeenCalledOnce()
    expect(loaded).not.toHaveBeenCalled()
    run()
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1))
    cancel()
    expect(window.cancelIdleCallback).toHaveBeenCalledWith(7)
  })

  it('falls back to a timeout without requestIdleCallback', async () => {
    const { preloadOnIdle } = await fresh()
    preloadOnIdle()
    expect(loaded).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1600)
    await vi.waitFor(() => expect(loaded).toHaveBeenCalledTimes(1))
  })

  it('the canceller stops the fallback timeout', async () => {
    const { preloadOnIdle } = await fresh()
    const cancel = preloadOnIdle()
    cancel()
    await vi.advanceTimersByTimeAsync(5000)
    expect(loaded).not.toHaveBeenCalled()
  })
})
