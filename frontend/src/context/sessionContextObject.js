// @ts-check
// The session context object, apart from the provider so Fast Refresh can reload the provider alone.
import { createContext } from 'react'

/** @typedef {{ id: string, name: string, email: string, role: string, avatarUrl?: string | null, org: { id: string, name?: string, plan?: string, currency?: string } }} SessionUser */
/**
 * @typedef {object} SessionValue
 * @property {SessionUser | null} user
 * @property {string | null} role
 * @property {SessionUser['org'] | null} org
 * @property {boolean} isAuthenticated
 * @property {boolean} isBootstrapping
 * @property {(credentials: { email: string, password: string }) => Promise<void>} login
 * @property {(payload: Record<string, unknown>) => Promise<{ verificationRequired: boolean }>} registerOrg
 * @property {(payload: Record<string, unknown>) => Promise<void>} acceptInvite
 * @property {() => Promise<void>} logout
 * @property {(resource: string, action: string) => boolean} can
 * @property {(patch: Partial<SessionUser>) => void} updateLocalUser
 */

export const SessionContext = createContext(/** @type {SessionValue | null} */ (null))
