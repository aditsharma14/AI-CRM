// @vitest-environment node
// Frontend/backend schema parity: for every form, the same inputs go through the frontend schema (src/schemas/) and the
// backend schema it feeds (backend/src/schemas/), and both must accept or reject them alike. This file is excluded from
// the frontend tsconfig on purpose: it imports the backend's schemas by relative path, and those are already checked
// by the backend's own tsc (backend/tsconfig.json); checking them here too would apply this project's options to
// someone else's files. It needs the backend's dependencies installed (CI's frontend job runs `npm ci` in backend/ too).
//
// A row is [label, input, frontendOk, backendOk = frontendOk, apiInput = input]:
//   - `input` is what the form holds; `apiInput` is what the API receives when that differs in shape (a number field
//     is a string in the form, a number on the wire);
//   - a row whose two sides differ is a *listed difference*: DIFFERENCES below says why, and the test fails if a
//     listed difference stops being one (a stale exception hides nothing), or an unlisted one appears;
//   - a second property holds for every row the frontend accepts: what the page sends (the schema's output) is also
//     accepted by the backend schema, so a form never passes validation and then 400s.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { describe, expect, it } from 'vitest'

import * as backendActivities from '../../../backend/src/schemas/activities.js'
import * as backendAuth from '../../../backend/src/schemas/auth.js'
import * as backendCrm from '../../../backend/src/schemas/crm.js'
import * as backendDeals from '../../../backend/src/schemas/deals.js'
import * as backendImports from '../../../backend/src/schemas/imports.js'
import * as backendIntegrations from '../../../backend/src/schemas/integrations.js'
import * as backendLeads from '../../../backend/src/schemas/leads.js'
import * as backendOrg from '../../../backend/src/schemas/org.js'
import { EVENT_TYPES as BACKEND_EVENTS } from '../../../backend/src/utils/webhookEvents.js'
import { WEBHOOK_EVENTS } from '../lib/constants.js'
import * as activities from './activities.js'
import * as auth from './auth.js'
import * as crm from './crm.js'
import * as deals from './deals.js'
import * as integrations from './integrations.js'
import * as leads from './leads.js'
import * as org from './org.js'

const here = (path) => fileURLToPath(new URL(path, import.meta.url))
const zodVersion = (path) => JSON.parse(readFileSync(here(path), 'utf8')).version

describe('the two packages use one zod', () => {
  it('has the same version in frontend/ and backend/', () => {
    // Different majors parse differently (z.coerce, error shapes); a bump must move both.
    expect(zodVersion('../../node_modules/zod/package.json')).toBe(
      zodVersion('../../../backend/node_modules/zod/package.json'),
    )
  })
})

const ID = '64b7f0c2a1b2c3d4e5f60718'
const chars = (n, c = 'a') => c.repeat(n)
const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'won', label: 'Closed Won', order: 1, closes: 'won' },
  { key: 'lost', label: 'Closed Lost', order: 2, closes: 'lost' },
]

/** [schema label, frontend schema, backend schema, apiInput mapper for the backend, rows] */
const SUITES = [
  {
    name: 'lead (create)',
    fe: leads.leadSchema,
    be: backendLeads.leadCreate,
    rows: [
      ['name only', { name: 'Acme' }, true],
      [
        'every field',
        { name: 'Acme', email: 'a@acme.co', phone: '+91 98765 43210', source: 'Web', status: 'new' },
        true,
      ],
      ['blank optionals are omitted', { name: 'Acme', email: '', phone: '', source: '' }, true],
      ['name empty', { name: '' }, false],
      ['name only whitespace', { name: '   ' }, false],
      ['name 500 characters (over the 200 cap)', { name: chars(500) }, false],
      ['email malformed', { name: 'Acme', email: 'not-an-email' }, false],
      ['email padded and upper case', { name: 'Acme', email: '  A@ACME.CO ' }, true],
      ['phone 5 characters', { name: 'Acme', phone: '12345' }, false],
      ['phone 6 characters', { name: 'Acme', phone: '123456' }, true],
      ['phone 20 characters', { name: 'Acme', phone: chars(20, '1') }, true],
      ['phone 21 characters', { name: 'Acme', phone: chars(21, '1') }, false],
      ['phone only whitespace', { name: 'Acme', phone: '      ' }, false],
      ['status unknown', { name: 'Acme', status: 'bogus' }, false],
      ['status empty', { name: 'Acme', status: '' }, false],
      ['status converted (only convert sets it)', { name: 'Acme', status: 'converted' }, false],
      ['an owner and a company', { name: 'Acme', ownerId: ID, companyId: ID }, true],
      ['blank owner and company are omitted', { name: 'Acme', ownerId: '', companyId: '' }, true],
      ['owner not an id', { name: 'Acme', ownerId: 'someone' }, false],
      ['company not an id', { name: 'Acme', companyId: 'acme' }, false],
    ],
  },
  {
    name: 'lead (update): a blank is a clear for the fields that can be cleared',
    fe: leads.leadSchema.partial(),
    be: backendLeads.leadUpdate,
    rows: [
      ['clear the phone', { phone: '' }, true],
      ['clear the company', { companyId: '' }, true],
      ['clear the email and source', { email: '', source: '' }, true],
      ['change the owner', { ownerId: ID }, true],
      ['owner not an id', { ownerId: 'someone' }, false],
    ],
  },
  {
    name: 'contact (create)',
    fe: crm.contactSchema,
    be: backendCrm.contactCreate,
    rows: [
      ['name only', { name: 'Jordan' }, true],
      ['every field', { name: 'Jordan', email: 'j@acme.co', phone: '555 0100 99', title: 'VP', companyId: ID }, true],
      ['blank optionals are omitted', { name: 'Jordan', email: '', phone: '', title: '', companyId: '' }, true],
      ['name empty', { name: '' }, false],
      ['email malformed', { name: 'Jordan', email: 'nope' }, false],
      ['phone too short', { name: 'Jordan', phone: '123' }, false],
      ['phone too long', { name: 'Jordan', phone: chars(21, '1') }, false],
      ['companyId not an id', { name: 'Jordan', companyId: 'not-an-id' }, false],
      ['companyId a 12-character string', { name: 'Jordan', companyId: 'abcdefghijkl' }, false],
      ['title only whitespace is blank', { name: 'Jordan', title: '   ' }, true],
    ],
  },
  {
    name: 'company (create)',
    fe: crm.companySchema,
    be: backendCrm.companyCreate,
    rows: [
      ['name only', { name: 'Acme' }, true],
      ['every field', { name: 'Acme', domain: 'ACME.com', industry: 'Software', size: '51-200' }, true],
      ['blank optionals are omitted', { name: 'Acme', domain: '', industry: '', size: '' }, true],
      ['name empty', { name: '' }, false],
      ['size unknown', { name: 'Acme', size: 'huge' }, false],
      ['size at each end of the scale', { name: 'Acme', size: '1000+' }, true],
    ],
  },
  {
    name: 'deal (create)',
    fe: deals.dealSchema,
    be: backendDeals.dealCreate,
    // The form holds the value as typed (a string); the API gets a number.
    rows: [
      [
        'company, contacts, currency and owner',
        { title: 'Big', value: '100', stageKey: 'new', currency: 'USD', companyId: ID, contactIds: [ID], ownerId: ID },
        true,
        true,
        { title: 'Big', value: 100, stageKey: 'new', currency: 'USD', companyId: ID, contactIds: [ID], ownerId: ID },
      ],
      [
        'currency unknown',
        { title: 'Big', value: '100', stageKey: 'new', currency: 'XYZ' },
        false,
        false,
        { title: 'Big', value: 100, stageKey: 'new', currency: 'XYZ' },
      ],
      [
        'a contact that is not an id',
        { title: 'Big', value: '100', stageKey: 'new', contactIds: ['ann'] },
        false,
        false,
        { title: 'Big', value: 100, stageKey: 'new', contactIds: ['ann'] },
      ],
      [
        'typical',
        { title: 'Big', value: '100', stageKey: 'new' },
        true,
        true,
        { title: 'Big', value: 100, stageKey: 'new' },
      ],
      [
        'zero is a value',
        { title: 'Big', value: '0', stageKey: 'new' },
        true,
        true,
        { title: 'Big', value: 0, stageKey: 'new' },
      ],
      [
        'negative',
        { title: 'Big', value: '-1', stageKey: 'new' },
        false,
        false,
        { title: 'Big', value: -1, stageKey: 'new' },
      ],
      [
        'the maximum',
        { title: 'Big', value: '10000000000', stageKey: 'new' },
        true,
        true,
        { title: 'Big', value: 10000000000, stageKey: 'new' },
      ],
      [
        'one above the maximum',
        { title: 'Big', value: '10000000001', stageKey: 'new' },
        false,
        false,
        { title: 'Big', value: 10000000001, stageKey: 'new' },
      ],
      [
        'two decimals',
        { title: 'Big', value: '0.1', stageKey: 'new' },
        true,
        true,
        { title: 'Big', value: 0.1, stageKey: 'new' },
      ],
      [
        'a 2-decimal amount a tolerance on v * 100 used to refuse',
        { title: 'Big', value: '679518137.93', stageKey: 'new' },
        true,
        true,
        { title: 'Big', value: 679518137.93, stageKey: 'new' },
      ],
      [
        'ten decimals',
        { title: 'Big', value: '1.0000000001', stageKey: 'new' },
        false,
        false,
        { title: 'Big', value: 1.0000000001, stageKey: 'new' },
      ],
      [
        'three decimals',
        { title: 'Big', value: '1.234', stageKey: 'new' },
        false,
        false,
        { title: 'Big', value: 1.234, stageKey: 'new' },
      ],
      [
        'not a number',
        { title: 'Big', value: 'abc', stageKey: 'new' },
        false,
        false,
        { title: 'Big', value: 'abc', stageKey: 'new' },
      ],
      [
        'title empty',
        { title: '', value: '1', stageKey: 'new' },
        false,
        false,
        { title: '', value: 1, stageKey: 'new' },
      ],
      [
        'stage empty',
        { title: 'Big', value: '1', stageKey: '' },
        false,
        false,
        { title: 'Big', value: 1, stageKey: '' },
      ],
      [
        'stage only whitespace',
        { title: 'Big', value: '1', stageKey: '  ' },
        false,
        false,
        { title: 'Big', value: 1, stageKey: '  ' },
      ],
    ],
  },
  {
    name: 'task (create)',
    fe: activities.taskSchema,
    be: backendActivities.activityCreate,
    api: (v) => ({ ...v, type: 'task' }),
    rows: [
      ['title only', { title: 'Call' }, true],
      ['every field', { title: 'Call', description: 'Ask', dueDate: '2026-06-15', priority: 'high' }, true],
      ['blank optionals are omitted', { title: 'Call', description: '', dueDate: '', priority: undefined }, true],
      ['title empty', { title: '' }, false],
      ['date not a date', { title: 'Call', dueDate: 'not-a-date' }, false],
      ['date with a time', { title: 'Call', dueDate: '2026-06-15T09:30' }, true],
      ['priority unknown', { title: 'Call', priority: 'urgent' }, false],
      // A blank priority is no priority: omitted in a create, cleared in an update (D16).
      ['priority empty', { title: 'Call', priority: '' }, true],
    ],
  },
  {
    name: 'calendar event (create)',
    fe: activities.eventSchema,
    be: backendActivities.activityCreate,
    api: (v) => ({ ...v, type: 'event' }),
    rows: [
      ['start only', { title: 'Demo', startAt: '2026-06-15T09:00' }, true],
      ['start and end', { title: 'Demo', startAt: '2026-06-15T09:00', endAt: '2026-06-15T10:00' }, true],
      ['blank end is omitted', { title: 'Demo', startAt: '2026-06-15T09:00', endAt: '' }, true],
      ['title empty', { title: '', startAt: '2026-06-15T09:00' }, false],
      ['start not a date', { title: 'Demo', startAt: 'garbage' }, false],
      ['end not a date', { title: 'Demo', startAt: '2026-06-15T09:00', endAt: 'garbage' }, false],
      ['start missing', { title: 'Demo' }, false, true],
      ['start blank', { title: 'Demo', startAt: '' }, false, true],
      ['end before start (D19)', { title: 'Demo', startAt: '2026-06-15T09:00', endAt: '2026-06-15T08:00' }, false],
      ['end at the start is allowed', { title: 'Demo', startAt: '2026-06-15T09:00', endAt: '2026-06-15T09:00' }, true],
      ['an assignee', { title: 'Demo', startAt: '2026-06-15T09:00', assigneeId: ID }, true],
      ['assignee not an id', { title: 'Demo', startAt: '2026-06-15T09:00', assigneeId: 'x' }, false],
    ],
  },
  {
    name: 'note (create)',
    fe: crm.noteSchema,
    be: backendCrm.noteCreate,
    api: (v) => ({ entityType: 'lead', entityId: ID, ...v }),
    rows: [
      ['valid', { body: 'Called, no answer' }, true],
      ['empty', { body: '' }, false],
      ['only whitespace', { body: '   \n ' }, false],
      ['5000 characters', { body: chars(5000) }, true],
      ['5001 characters', { body: chars(5001) }, false],
    ],
  },
  {
    name: 'team (create)',
    fe: org.teamSchema,
    be: backendOrg.teamCreate,
    rows: [
      ['valid', { name: 'Closers' }, true],
      ['empty', { name: '' }, false],
      ['only whitespace', { name: '  ' }, false],
    ],
  },
  {
    name: 'pipeline stage names',
    fe: org.stagesSchema,
    be: backendOrg.pipelineStagesUpdate,
    // The editor holds { stages: [...] }; the API takes the array.
    api: (v) => v.stages,
    rows: [
      ['valid', { stages: STAGES }, true],
      ['a label empty', { stages: STAGES.map((s, i) => (i === 0 ? { ...s, label: '' } : s)) }, false],
      ['a label only whitespace', { stages: STAGES.map((s, i) => (i === 0 ? { ...s, label: '  ' } : s)) }, false],
      [
        'an order that is not a number',
        { stages: STAGES.map((s, i) => (i === 0 ? { ...s, order: 'first' } : s)) },
        false,
      ],
      [
        'closes that is neither won nor lost',
        { stages: STAGES.map((s, i) => (i === 0 ? { ...s, closes: 'maybe' } : s)) },
        false,
      ],
      [
        'closes: null is kept (closes nothing)',
        { stages: STAGES.map((s) => (s.key === 'new' ? { ...s, closes: null } : s)) },
        true,
      ],
      ['no stage closes as won', { stages: STAGES.filter((s) => s.key !== 'won') }, true, false],
    ],
  },
  {
    name: 'sign in',
    fe: auth.loginSchema,
    be: backendAuth.login,
    rows: [
      ['valid', { email: 'a@acme.co', password: 'x' }, true],
      ['an old short password still signs in', { email: 'a@acme.co', password: '1' }, true],
      ['email malformed', { email: 'nope', password: 'x' }, false],
      ['password empty', { email: 'a@acme.co', password: '' }, false],
    ],
  },
  {
    name: 'register an org',
    fe: auth.registerSchema,
    be: backendAuth.registerOrg,
    rows: [
      ['valid', { orgName: 'Acme', name: 'Sam', email: 'sam@acme.co', password: 'correct-horse' }, true],
      ['org name 1 character', { orgName: 'A', name: 'Sam', email: 'sam@acme.co', password: 'correct-horse' }, false],
      ['org name 2 characters', { orgName: 'AB', name: 'Sam', email: 'sam@acme.co', password: 'correct-horse' }, true],
      ['name empty', { orgName: 'Acme', name: '', email: 'sam@acme.co', password: 'correct-horse' }, false],
      [
        'name 120 characters',
        { orgName: 'Acme', name: chars(120), email: 'sam@acme.co', password: 'correct-horse' },
        true,
      ],
      [
        'name 121 characters',
        { orgName: 'Acme', name: chars(121), email: 'sam@acme.co', password: 'correct-horse' },
        false,
      ],
      ['email malformed', { orgName: 'Acme', name: 'Sam', email: 'sam@', password: 'correct-horse' }, false],
    ],
  },
  {
    name: 'accept an invite',
    fe: auth.acceptInviteSchema,
    be: backendAuth.acceptInvite,
    api: (v) => ({ token: 't', ...v }),
    rows: [
      ['valid', { name: 'Sam', password: 'correct-horse' }, true],
      ['name empty', { name: '', password: 'correct-horse' }, false],
      ['name 121 characters', { name: chars(121), password: 'correct-horse' }, false],
      ['password too short', { name: 'Sam', password: 'short' }, false],
    ],
  },
  {
    name: 'forgot password',
    fe: auth.forgotSchema,
    be: backendAuth.forgotPassword,
    rows: [
      ['valid', { email: 'a@acme.co' }, true],
      ['malformed', { email: 'a@' }, false],
      ['empty', { email: '' }, false],
    ],
  },
  {
    name: 'confirm email',
    fe: auth.verifyEmailSchema,
    be: backendAuth.verifyEmail,
    api: (v) => ({ token: 't', password: v.password }),
    rows: [
      ['valid', { password: 'x' }, true],
      ['password empty', { password: '' }, false],
    ],
  },
  {
    name: 'reset password',
    fe: auth.resetSchema,
    be: backendAuth.resetPassword,
    api: (v) => ({ token: 't', password: v.password }),
    rows: [
      ['valid', { password: 'correct-horse', confirmPassword: 'correct-horse' }, true],
      ['too short', { password: 'short', confirmPassword: 'short' }, false],
      ['confirmation differs', { password: 'correct-horse', confirmPassword: 'correct-horses' }, false, true],
    ],
  },
  {
    name: 'org profile',
    fe: org.orgSchema,
    be: backendOrg.orgProfileUpdate,
    rows: [
      ['valid', { name: 'Acme', currency: 'USD' }, true],
      ['name 1 character', { name: 'A', currency: 'USD' }, false],
      ['name padded to 1 character', { name: ' A ', currency: 'USD' }, false],
      ['currency unknown', { name: 'Acme', currency: 'XYZ' }, false],
      ['currency empty', { name: 'Acme', currency: '' }, false],
      ['currency missing', { name: 'Acme' }, false, true],
    ],
  },
  {
    name: 'webhook endpoint',
    fe: integrations.webhookSchema,
    be: backendIntegrations.webhookCreate,
    rows: [
      ['url and every event', { url: 'https://hooks.acme.test/in', events: ['*'] }, true],
      [
        'a few events and a description',
        { url: 'https://h.test/', events: ['lead.created', 'deal.closed'], description: 'CRM' },
        true,
      ],
      ['blank description', { url: 'https://h.test/', events: ['*'], description: '' }, true],
      ['url empty', { url: '', events: ['*'] }, false],
      ['url only whitespace', { url: '   ', events: ['*'] }, false],
      ['url 2048 characters', { url: chars(2048), events: ['*'] }, true],
      ['url 2049 characters', { url: chars(2049), events: ['*'] }, false],
      ['no events', { url: 'https://h.test/', events: [] }, false],
      ['unknown event', { url: 'https://h.test/', events: ['lead.exploded'] }, false],
      ['description 200 characters', { url: 'https://h.test/', events: ['*'], description: chars(200) }, true],
      ['description 201 characters', { url: 'https://h.test/', events: ['*'], description: chars(201) }, false],
    ],
  },
  {
    name: 'csv import mapping',
    fe: integrations.importMappingSchema,
    be: backendImports.importMapping,
    rows: [
      ['name column only', { name: 'Full name' }, true],
      ['every lead column', { name: 'N', email: 'E', phone: 'P', source: 'S' }, true],
      // The page sends only the columns that were chosen (importExportTab's mappingOf).
      ['blank optional columns are omitted', { name: 'N', email: '', phone: '' }, true, true, { name: 'N' }],
      ['no name column', { email: 'E' }, false],
      ['name column empty', { name: '' }, false],
    ],
  },
  {
    name: 'invite a member',
    fe: org.inviteSchema,
    be: backendOrg.memberInvite,
    rows: [
      ['valid', { email: 'a@acme.co', role: 'manager' }, true],
      ['the owner role can not be assigned', { email: 'a@acme.co', role: 'owner' }, false],
      ['email malformed', { email: 'a', role: 'member' }, false],
    ],
  },
  {
    name: 'email template',
    fe: org.templateSchema,
    be: backendOrg.emailTemplateCreate,
    rows: [
      ['valid', { name: 'Hello', subject: 'Hi', body: 'Text' }, true],
      ['name empty', { name: '', subject: 'Hi', body: 'Text' }, false],
      ['subject whitespace', { name: 'Hello', subject: '  ', body: 'Text' }, false],
      ['body empty', { name: 'Hello', subject: 'Hi', body: '' }, false],
    ],
  },
  {
    name: 'profile name',
    fe: org.profileSchema,
    be: backendOrg.profileUpdate,
    rows: [
      ['valid', { name: 'Sam' }, true],
      ['empty', { name: '' }, false],
      ['whitespace', { name: '   ' }, false],
      ['120 characters', { name: chars(120) }, true],
      ['121 characters', { name: chars(121) }, false],
    ],
  },
  {
    name: 'change password',
    fe: org.passwordSchema,
    be: backendOrg.passwordChange,
    api: (v) => ({ currentPassword: v.currentPassword, newPassword: v.newPassword }),
    rows: [
      ['valid', { currentPassword: 'old', newPassword: 'correct-horse', confirmPassword: 'correct-horse' }, true],
      ['current empty', { currentPassword: '', newPassword: 'correct-horse', confirmPassword: 'correct-horse' }, false],
      ['new too short', { currentPassword: 'old', newPassword: 'short', confirmPassword: 'short' }, false],
      [
        'confirmation differs',
        { currentPassword: 'old', newPassword: 'correct-horse', confirmPassword: 'other-horse' },
        false,
        true,
      ],
    ],
  },
]

// The password rule has its own table: bytes, not characters, and never trimmed. Run through each schema that sets one.
const PASSWORDS = [
  ['8 characters', 'abcdefgh', true],
  ['7 characters', 'abcdefg', false],
  ['8 spaces', '        ', false],
  ['8 characters with surrounding spaces is kept as typed', ' abcdef ', true],
  ['72 ASCII bytes', chars(72), true],
  ['73 ASCII bytes', chars(73), false],
  ['36 two-byte characters (72 bytes)', chars(36, 'é'), true],
  ['37 two-byte characters (74 bytes)', chars(37, 'é'), false],
  ['18 four-byte emoji (72 bytes)', chars(18, '😀'), true],
  ['19 four-byte emoji (76 bytes)', chars(19, '😀'), false],
  ['8 emoji count as 8 characters', chars(8, '😀'), true],
  ['7 emoji are 7 characters', chars(7, '😀'), false],
]

/** The explained differences: a suite and row label -> why the two sides are allowed to disagree. */
const DIFFERENCES = {
  'calendar event (create)|start missing':
    'the form requires a start; the API schema leaves startAt optional for every type',
  'calendar event (create)|start blank': 'same: a blank start is a missing one',
  'reset password|confirmation differs': 'confirmPassword exists only in the form; the API never receives it',
  'pipeline stage names|no stage closes as won':
    'the editor only renames labels; which stage closes a deal is config the API checks across the whole list',
  'org profile|currency missing': 'the form always sends both fields; the API accepts either one alone',
  'change password|confirmation differs': 'confirmPassword exists only in the form; the API never receives it',
}

describe.each(SUITES)('$name', ({ name, fe, be, api = (v) => v, rows }) => {
  it.each(rows)('%s', (label, input, feOk, beOk = feOk, apiInput = api(input)) => {
    const front = fe.safeParse(input)
    const back = be.safeParse(apiInput)
    expect(front.success, `frontend: ${JSON.stringify(front.error?.issues ?? 'accepted')}`).toBe(feOk)
    expect(back.success, `backend: ${JSON.stringify(back.error?.issues ?? 'accepted')}`).toBe(beOk)

    const key = `${name}|${label}`
    // A listed difference is exactly a row where the two sides disagree.
    expect(
      Boolean(DIFFERENCES[key]),
      `${key}: ${feOk === beOk ? 'listed, but the sides agree' : 'sides disagree but not listed'}`,
    ).toBe(feOk !== beOk)

    // What the page sends is what the API takes: if the form passes, the backend accepts the form's output.
    if (front.success && feOk && beOk) expect(be.safeParse(api(front.data)).success).toBe(true)
  })
})

describe.each([
  [
    'register',
    auth.registerSchema,
    backendAuth.registerOrg,
    (password) => ({ orgName: 'Acme', name: 'Sam', email: 'a@acme.co', password }),
    (v) => v,
  ],
  [
    'accept invite',
    auth.acceptInviteSchema,
    backendAuth.acceptInvite,
    (password) => ({ name: 'Sam', password }),
    (v) => ({ token: 't', ...v }),
  ],
  [
    'reset',
    auth.resetSchema,
    backendAuth.resetPassword,
    (password) => ({ password, confirmPassword: password }),
    (v) => ({ token: 't', password: v.password }),
  ],
  [
    'change',
    org.passwordSchema,
    backendOrg.passwordChange,
    (password) => ({ currentPassword: 'old', newPassword: password, confirmPassword: password }),
    (v) => ({ currentPassword: v.currentPassword, newPassword: v.newPassword }),
  ],
])('the password rule in %s', (_name, fe, be, build, api) => {
  it.each(PASSWORDS)('%s', (_label, password, ok) => {
    expect(fe.safeParse(build(password)).success).toBe(ok)
    expect(be.safeParse(api(build(password))).success).toBe(ok)
  })
})

describe('webhook events', () => {
  it('the form offers exactly the event types the backend accepts', () => {
    expect([...WEBHOOK_EVENTS]).toEqual([...BACKEND_EVENTS])
  })
})

describe('the explained differences are all in use', () => {
  it('lists no difference that no row exercises', () => {
    const used = new Set(
      SUITES.flatMap((s) => s.rows.filter((r) => r[2] !== (r[3] ?? r[2])).map((r) => `${s.name}|${r[0]}`)),
    )
    expect([...Object.keys(DIFFERENCES)].filter((k) => !used.has(k))).toEqual([])
  })
})

// Free text has a cap on both sides (audit R1-18): a name, title, label or subject is at most 200 characters, a description
// 2,000, an email template's body 10,000. One more character is refused by the form and by the API alike.
const TITLE_MAX = 200
const TEXT_MAX = 2000
const TEMPLATE_BODY_MAX = 10_000
describe.each([
  ['lead name', leads.leadSchema, backendLeads.leadCreate, (v) => ({ name: v }), TITLE_MAX],
  ['lead source', leads.leadSchema, backendLeads.leadCreate, (v) => ({ name: 'Acme', source: v }), TITLE_MAX],
  ['contact name', crm.contactSchema, backendCrm.contactCreate, (v) => ({ name: v }), TITLE_MAX],
  ['contact job title', crm.contactSchema, backendCrm.contactCreate, (v) => ({ name: 'Jo', title: v }), TITLE_MAX],
  ['company name', crm.companySchema, backendCrm.companyCreate, (v) => ({ name: v }), TITLE_MAX],
  ['company domain', crm.companySchema, backendCrm.companyCreate, (v) => ({ name: 'Acme', domain: v }), TITLE_MAX],
  ['company industry', crm.companySchema, backendCrm.companyCreate, (v) => ({ name: 'Acme', industry: v }), TITLE_MAX],
  [
    'deal title',
    deals.dealSchema,
    backendDeals.dealCreate,
    (v) => ({ title: v, value: '1', stageKey: 'new' }),
    TITLE_MAX,
    (v) => ({ ...v, value: 1 }),
  ],
  [
    'task title',
    activities.taskSchema,
    backendActivities.activityCreate,
    (v) => ({ title: v }),
    TITLE_MAX,
    (v) => ({ ...v, type: 'task' }),
  ],
  [
    'task description',
    activities.taskSchema,
    backendActivities.activityCreate,
    (v) => ({ title: 'Call', description: v }),
    TEXT_MAX,
    (v) => ({ ...v, type: 'task' }),
  ],
  [
    'event title',
    activities.eventSchema,
    backendActivities.activityCreate,
    (v) => ({ title: v, startAt: '2026-06-15T09:00' }),
    TITLE_MAX,
    (v) => ({ ...v, type: 'event' }),
  ],
  [
    'organisation name (register)',
    auth.registerSchema,
    backendAuth.registerOrg,
    (v) => ({ orgName: v, name: 'Sam', email: 'sam@acme.co', password: 'correct-horse' }),
    TITLE_MAX,
  ],
  [
    'organisation name (settings)',
    org.orgSchema,
    backendOrg.orgProfileUpdate,
    (v) => ({ name: v, currency: 'USD' }),
    TITLE_MAX,
  ],
  ['team name', org.teamSchema, backendOrg.teamCreate, (v) => ({ name: v }), TITLE_MAX],
  [
    'template name',
    org.templateSchema,
    backendOrg.emailTemplateCreate,
    (v) => ({ name: v, subject: 'S', body: 'B' }),
    TITLE_MAX,
  ],
  [
    'template subject',
    org.templateSchema,
    backendOrg.emailTemplateCreate,
    (v) => ({ name: 'N', subject: v, body: 'B' }),
    TITLE_MAX,
  ],
  [
    'template body',
    org.templateSchema,
    backendOrg.emailTemplateCreate,
    (v) => ({ name: 'N', subject: 'S', body: v }),
    TEMPLATE_BODY_MAX,
  ],
])('length cap: %s', (_name, fe, be, build, max, api = (v) => v) => {
  it.each([
    [max, true],
    [max + 1, false],
    [90_000, false],
  ])('%i characters -> accepted: %s, on both sides', (n, ok) => {
    const input = build(chars(n))
    expect(fe.safeParse(input).success, `frontend with ${n}`).toBe(ok)
    expect(be.safeParse(api(input)).success, `backend with ${n}`).toBe(ok)
  })
})
