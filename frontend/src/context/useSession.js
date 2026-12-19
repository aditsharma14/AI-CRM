// @ts-check
// The hook that reads the session (user, role, can()); only valid under SessionProvider.
import { useContext } from 'react'

import { SessionContext } from './sessionContextObject.js'

export function useSession() {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used within a SessionProvider')
  return ctx
}
