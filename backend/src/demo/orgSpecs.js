// @ts-check
// The two demo organisations (ADR 0032): who is in each, what currency they work in, and which environment variable
// holds each account's password (never a value here).

/**
 * @typedef {object} DemoAccount
 * @property {'owner' | 'admin' | 'manager' | 'member'} role
 * @property {string} name
 * @property {string} passwordVar
 */
/**
 * @typedef {object} DemoOrgSpec
 * @property {string} name
 * @property {'INR' | 'USD'} currency
 * @property {string} slug The email domain is `<slug>-demo.example.com`.
 * @property {number} seed The fixed seed for this org's data.
 * @property {DemoAccount[]} accounts
 */

/** @type {DemoOrgSpec[]} */
export const DEMO_ORGS = [
  {
    name: 'Nimbus Demo Co',
    currency: 'INR',
    slug: 'nimbus',
    seed: 1101,
    accounts: [
      { role: 'owner', name: 'Aditi Verma', passwordVar: 'DEMO_PASSWORD_OWNER' },
      { role: 'admin', name: 'Rahul Menon', passwordVar: 'DEMO_PASSWORD_ADMIN' },
      { role: 'manager', name: 'Sneha Kulkarni', passwordVar: 'DEMO_PASSWORD_MANAGER' },
      { role: 'member', name: 'Kabir Nair', passwordVar: 'DEMO_PASSWORD_MEMBER' },
    ],
  },
  {
    name: 'Northwind Demo',
    currency: 'USD',
    slug: 'northwind',
    seed: 2202,
    accounts: [
      { role: 'owner', name: 'Hannah Brandt', passwordVar: 'DEMO_PASSWORD_NORTHWIND_OWNER' },
      { role: 'manager', name: 'Marco Ferraro', passwordVar: 'DEMO_PASSWORD_NORTHWIND_MANAGER' },
      { role: 'member', name: 'Lena Fischer', passwordVar: 'DEMO_PASSWORD_NORTHWIND_MEMBER' },
    ],
  },
]

/** Default volumes per organisation (the plan's numbers). */
export const DEFAULT_COUNTS = { leads: 250, companies: 60, contacts: 150, deals: 80, activities: 300, notes: 200 }
