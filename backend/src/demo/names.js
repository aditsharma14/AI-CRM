// @ts-check
// Invented names for the demo data. Every person, company and domain is made up from these lists (and the domains are on
// example.com, which is reserved for documentation), so no real person, company or address can appear.
import { pick } from './random.js'

const FIRST = [
  'Aarav',
  'Diya',
  'Kabir',
  'Meera',
  'Rohan',
  'Isha',
  'Vihaan',
  'Anaya',
  'Arjun',
  'Tara',
  'Neel',
  'Riya',
  'Samar',
  'Zoya',
  'Dev',
  'Leela',
  'Omar',
  'Nina',
  'Caleb',
  'Maya',
  'Elias',
  'Hana',
  'Jonas',
  'Priya',
  'Felix',
  'Sana',
  'Marco',
  'Ines',
  'Tomas',
  'Lena',
]
const LAST = [
  'Sharma',
  'Nair',
  'Kulkarni',
  'Bose',
  'Reddy',
  'Menon',
  'Desai',
  'Iyer',
  'Kapoor',
  'Rao',
  'Hale',
  'Quinn',
  'Marsh',
  'Vance',
  'Brandt',
  'Okafor',
  'Lindqvist',
  'Moreau',
  'Tanaka',
  'Ferraro',
  'Novak',
  'Castillo',
  'Haddad',
  'Petrov',
  'Fischer',
  'Silva',
  'Jensen',
  'Costa',
  'Weber',
  'Ng',
]
const WORD_A = [
  'Alder',
  'Brisk',
  'Cobalt',
  'Dune',
  'Ember',
  'Fable',
  'Garnet',
  'Harbor',
  'Indigo',
  'Juniper',
  'Kestrel',
  'Lumen',
  'Meadow',
  'Nimble',
  'Orchard',
  'Pebble',
  'Quartz',
  'Ridge',
  'Saffron',
  'Tundra',
  'Umber',
  'Vista',
  'Willow',
  'Yonder',
  'Zephyr',
]
const WORD_B = [
  'Systems',
  'Foods',
  'Textiles',
  'Logistics',
  'Analytics',
  'Retail',
  'Energy',
  'Health',
  'Labs',
  'Works',
  'Freight',
  'Media',
  'Robotics',
  'Finance',
  'Learning',
  'Travel',
]
export const INDUSTRIES = [
  'Software',
  'Retail',
  'Manufacturing',
  'Logistics',
  'Healthcare',
  'Education',
  'Finance',
  'Media',
  'Energy',
  'Hospitality',
]
export const SOURCES = [
  'Website',
  'Referral',
  'Trade show',
  'Cold outreach',
  'Webinar',
  'Partner',
  'Social media',
  'Inbound call',
]
export const TITLES = [
  'Head of Operations',
  'Procurement Manager',
  'Founder',
  'IT Director',
  'Finance Lead',
  'Sales Manager',
  'Product Owner',
  'Office Manager',
]

/**
 * @param {() => number} r
 * @returns {{ first: string, last: string }}
 */
export const person = (r) => ({ first: pick(r, FIRST), last: pick(r, LAST) })

/**
 * A company name that is unique within `taken` (adds a numeral when the combination repeats).
 * @param {() => number} r
 * @param {Set<string>} taken
 * @returns {string}
 */
export function companyName(r, taken) {
  for (let tries = 0; ; tries++) {
    const name = `${pick(r, WORD_A)} ${pick(r, WORD_B)}${tries > 20 ? ` ${tries}` : ''}`
    if (!taken.has(name)) {
      taken.add(name)
      return name
    }
  }
}

/**
 * @param {string} text
 * @returns {string} A lowercase, dash-separated slug.
 */
export const slug = (text) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')

/**
 * A phone number in a range no carrier assigns: +91 00000 xxxxx and +1 202 555 01xx.
 * @param {() => number} r
 * @param {'INR'|'USD'} currency
 * @returns {string}
 */
export const phone = (r, currency) =>
  currency === 'INR'
    ? `+91 00000 ${String(Math.floor(r() * 100000)).padStart(5, '0')}`
    : `+1 202 555 01${String(Math.floor(r() * 100)).padStart(2, '0')}`

export const NOTE_BODIES = [
  'Called and left a voicemail; will try again Thursday.',
  'Asked for a revised quote with a longer payment term.',
  'Met on the call: interested in the annual plan, wants a demo for their team.',
  'Sent the proposal; waiting on their finance team.',
  'They compare us with two other vendors and care most about onboarding time.',
  'Budget approved for next quarter; follow up in the first week.',
  'Intro email replied: please reach out after their audit finishes.',
  'Needs an integration with their invoicing tool; checked with the team, feasible.',
  'Decision maker is on leave until the 15th.',
  'Happy with the pilot; asked about volume pricing.',
]
