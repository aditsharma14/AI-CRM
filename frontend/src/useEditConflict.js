// @ts-check
// The edit dialogs' stale-save state (409 STALE_SAVE). Its own file: hooks.js is in the entry chunk, and only the pages
// that edit records need this.
import { useCallback, useState } from 'react'

import { isConflict } from './lib/editConflict.js'

/**
 * What an edit dialog needs to handle a stale save (409 CONFLICT): remember what the user tried to save, and, once they
 * choose, either move on to the latest `updatedAt` keeping their text, or load their colleague's version.
 * @param {object} options
 * @param {string} options.resource e.g. 'leads'
 * @param {Record<string, any> | null} options.editing The record in the dialog (null when closed or a new one).
 * @param {(record: any) => void} options.setEditing
 * @returns {{ conflict: null | { mine: Record<string, unknown>, kept?: boolean }, noteFailure: (error: unknown, mine: Record<string, unknown>) => boolean, clear: () => void, keepMine: (latest: any) => void, useTheirs: (latest: any, openLatest: (record: any) => void) => void }}
 */
export function useEditConflict({ editing, setEditing }) {
  const [conflict, setConflict] = useState(
    /** @type {null | { mine: Record<string, unknown>, kept?: boolean }} */ (null),
  )
  const clear = useCallback(() => setConflict(null), [])
  return {
    // Only while a dialog is open: a save that closes it leaves nothing to show.
    conflict: editing?._id ? conflict : null,
    clear,
    /** True when `error` was a conflict (and is now shown). */
    noteFailure: (error, mine) => {
      if (!isConflict(error)) return false
      setConflict({ mine })
      return true
    },
    keepMine: (latest) => {
      // The form keeps the user's text; only the token moves on. Nothing is saved until they press Save.
      setEditing({ ...editing, updatedAt: latest.updatedAt })
      setConflict((current) => current && { ...current, kept: true })
    },
    /** Loads the colleague's version through the page's own `openEdit`. */
    useTheirs: (latest, openLatest) => {
      setConflict(null)
      openLatest(latest)
    },
  }
}
