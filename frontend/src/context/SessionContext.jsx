// @ts-check
// Auth + active org + role + permission-check state.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import {
  api,
  isTransient,
  refreshSession,
  setAccessToken,
  setOnReconnecting,
  setOnUnauthorized,
} from '../api/client.js'
import { hasPermission } from '../lib/constants.js'
import { queryClient } from '../lib/queryClient.js'
import { SessionContext } from './sessionContextObject.js'

/**
 * @param {{ children: import('react').ReactNode }} props
 * @returns {import('react').JSX.Element}
 */
export function SessionProvider({ children }) {
  const [user, setUser] = useState(/** @type {import('./sessionContextObject.js').SessionUser | null} */ (null))
  const [isBootstrapping, setIsBootstrapping] = useState(true)
  // A refresh the server could not answer (busy, down, offline) is being asked again; the session is kept meanwhile.
  const [reconnecting, setReconnecting] = useState(false)
  useEffect(() => {
    setOnReconnecting(setReconnecting)
  }, [])

  const applySession = useCallback(
    (
      /** @type {{ accessToken: string, user: import('./sessionContextObject.js').SessionUser }} */ {
        accessToken,
        user: nextUser,
      },
    ) => {
      setAccessToken(accessToken)
      setUser(nextUser)
    },
    [],
  )

  const clearSession = useCallback(() => {
    setAccessToken(null)
    setUser(null)
    queryClient.clear()
  }, [])

  // Silent bootstrap: an httpOnly refresh cookie from a previous visit, if
  // still valid, re-establishes the session without a login screen flash.
  //
  // hasBootstrapped survives React StrictMode's dev-only double-invoke of
  // this effect (mount → cleanup → mount again) because refs persist across
  // that simulated remount. Without it, both invocations would fire their
  // own POST /auth/refresh with the same cookie — refresh tokens rotate on
  // use, so only one of those two calls can succeed, and it's not
  // guaranteed to be the one whose closure is still "current" by the time
  // it resolves. That's a real race, not just a dev-mode oddity (the same
  // thing can happen for real with two browser tabs loading at once), which
  // is why authService.refresh() is also written to fail that second call
  // cleanly instead of crashing — but the best fix is not sending it twice.
  // No `cancelled`-flag cleanup on purpose: SessionProvider wraps the whole
  // app and never unmounts while the page is open. A cancelled flag would be
  // left true by StrictMode's first invocation, so setIsBootstrapping(false)
  // would never run and the app would stay on its spinner.
  const hasBootstrapped = useRef(false)
  useEffect(() => {
    if (hasBootstrapped.current) return
    hasBootstrapped.current = true

    // Only a 401 means "no session". A busy or unreachable server is asked again (the banner says so) until it answers.
    ;(async () => {
      for (;;) {
        try {
          applySession(await refreshSession())
          return
        } catch (error) {
          if (!isTransient(error)) return
        }
      }
    })().finally(() => setIsBootstrapping(false))
  }, [applySession])

  useEffect(() => {
    setOnUnauthorized(clearSession)
  }, [clearSession])

  const login = useCallback(
    async (/** @type {{ email: string, password: string }} */ credentials) => {
      const { data } = await api.post('/auth/login', credentials)
      applySession(data.data)
    },
    [applySession],
  )

  const registerOrg = useCallback(
    async (/** @type {Record<string, unknown>} */ payload) => {
      const { data } = await api.post('/auth/register-org', payload)
      // With email on there is no session yet: the owner confirms the address first (a 202).
      if (data.data?.verificationRequired) return { verificationRequired: true }
      applySession(data.data)
      return { verificationRequired: false }
    },
    [applySession],
  )

  const acceptInvite = useCallback(
    async (/** @type {Record<string, unknown>} */ payload) => {
      const { data } = await api.post('/auth/accept-invite', payload)
      applySession(data.data)
    },
    [applySession],
  )

  const logout = useCallback(async () => {
    await api.post('/auth/logout').catch(() => {})
    clearSession()
  }, [clearSession])

  const can = useCallback(
    (/** @type {string} */ resource, /** @type {string} */ action) =>
      user ? hasPermission(user.role, resource, action) : false,
    [user],
  )

  // Settings' Profile tab calls this after a successful PATCH /org/me so the
  // header avatar/name update immediately, instead of waiting for the next
  // login or silent refresh to pick up the change.
  const updateLocalUser = useCallback(
    (/** @type {Partial<import('./sessionContextObject.js').SessionUser>} */ patch) =>
      setUser((prev) => (prev ? { ...prev, ...patch } : prev)),
    [],
  )

  const value = useMemo(
    () => ({
      user,
      role: user?.role ?? null,
      org: user?.org ?? null,
      isAuthenticated: Boolean(user),
      isBootstrapping,
      login,
      registerOrg,
      acceptInvite,
      logout,
      can,
      updateLocalUser,
    }),
    [user, isBootstrapping, login, registerOrg, acceptInvite, logout, can, updateLocalUser],
  )

  return (
    <SessionContext.Provider value={value}>
      {reconnecting && (
        <div role="status" className="border-b border-border bg-accent-50 px-4 py-2 text-center text-sm text-accent">
          Reconnecting… your session is kept.
        </div>
      )}
      {children}
    </SessionContext.Provider>
  )
}
