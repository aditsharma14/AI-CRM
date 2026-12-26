// @ts-check
// Shell state that is not a component: the remembered sidebar width and the overlay warm-up props.
import { preloadOverlays } from './preloadOverlays.js'

const SIDEBAR_KEY = 'sidebar-collapsed'

// Storage can throw (private windows, blocked site data); the shell works the same without it.
export function readCollapsed() {
  try {
    return localStorage.getItem(SIDEBAR_KEY) === '1'
  } catch {
    return false
  }
}
/** @param {boolean} value */
export function writeCollapsed(value) {
  try {
    localStorage.setItem(SIDEBAR_KEY, value ? '1' : '0')
  } catch {
    // not remembered; fine
  }
}

// Anything that signals "someone is about to open an overlay": start the download now (a no-op once started).
export const warmUp = { onPointerEnter: preloadOverlays, onTouchStart: preloadOverlays, onFocus: preloadOverlays }
