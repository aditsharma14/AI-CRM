// Radix returns focus on close only to its own Trigger. Our dialogs and drawers are opened by ordinary buttons, so
// this remembers what had focus when `open` turned true and gives it back on close (if it is still on the page).
import { useLayoutEffect, useRef } from 'react'

export function useReturnFocus(open) {
  const opener = useRef(null)
  // A layout effect runs before Radix's focus scope moves focus into the content.
  useLayoutEffect(() => {
    if (open) opener.current = document.activeElement
  }, [open])
  return (event) => {
    event.preventDefault()
    const el = opener.current
    opener.current = null
    if (el instanceof HTMLElement && el.isConnected) el.focus()
  }
}
