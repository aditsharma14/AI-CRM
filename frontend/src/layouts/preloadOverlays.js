// @ts-check
// The shell's overlays (mobile drawer, account menu, notifications) are Radix, in a lazy chunk so the first load stays
// small. They are navigation, so their first tap must not wait on a download: the chunk is requested once the page has
// painted and the browser is idle, and again (a no-op once started) on the first sign that someone is about to use one.
let pending

/** Starts (once) and returns the import of the overlays chunk. A failed import can be tried again. */
export function preloadOverlays() {
  // The search palette is a lazy chunk too and is warmed with them, so its first open does not wait for a download.
  void import('../components/GlobalSearch.jsx').catch(() => {})
  pending ??= import('./ShellOverlays.jsx').catch((error) => {
    pending = undefined
    throw error
  })
  return pending
}

/** Preloads when the browser is idle (a timeout where requestIdleCallback is missing). Returns a canceller. */
export function preloadOnIdle() {
  const start = () => void preloadOverlays().catch(() => {})
  if (typeof window.requestIdleCallback === 'function') {
    const id = window.requestIdleCallback(start, { timeout: 3000 })
    return () => window.cancelIdleCallback(id)
  }
  const id = window.setTimeout(start, 1500)
  return () => window.clearTimeout(id)
}
