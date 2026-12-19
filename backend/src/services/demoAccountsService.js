// @ts-check
// What the login page of a demo server offers: three "Try as" accounts of the first demo organisation. The passwords are
// published on purpose (the demo's data is synthetic and resets every night), and only while DEMO_MODE is on; when it is
// off the answer is `enabled: false` with nothing in it (ADR 0032).
import { env } from '../config/index.js'
import { DEMO_ORGS } from '../demo/orgSpecs.js'

const OFFERED = /** @type {const} */ (['owner', 'manager', 'member'])
const LABELS = { owner: 'Owner', manager: 'Manager', member: 'Member' }

/**
 * @param {Record<string, string | undefined>} [environment]
 * @returns {{ enabled: boolean, accounts: { role: string, label: string, email: string, password: string }[] }}
 */
export function demoLoginHints(environment = process.env) {
  if (!env.demoMode) return { enabled: false, accounts: [] }
  const org = /** @type {import('../demo/orgSpecs.js').DemoOrgSpec} */ (DEMO_ORGS[0])
  const accounts = OFFERED.flatMap((role) => {
    const account = org.accounts.find((a) => a.role === role)
    const password = account && environment[account.passwordVar]
    return account && password
      ? [{ role, label: LABELS[role], email: `${role}@${org.slug}-demo.example.com`, password }]
      : []
  })
  return { enabled: accounts.length > 0, accounts }
}
