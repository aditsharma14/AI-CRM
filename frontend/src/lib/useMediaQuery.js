// @ts-check
// useMediaQuery: a live CSS media query. Its own file (not hooks.js) so the first load, which imports hooks.js, doesn't carry it.
import { useSyncExternalStore } from 'react'

/**
 * Whether a CSS media query matches, live. Without `matchMedia` (jsdom, an old browser, the server) it answers `fallback`,
 * so a component picks its desktop layout there unless told otherwise.
 * @param {string} query
 * @param {boolean} [fallback]
 * @returns {boolean}
 */
export function useMediaQuery(query, fallback = false) {
  return useSyncExternalStore(
    (notify) => {
      const list = typeof window.matchMedia === 'function' ? window.matchMedia(query) : null
      list?.addEventListener('change', notify)
      return () => list?.removeEventListener('change', notify)
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : fallback),
    () => fallback,
  )
}
