// The member and profile steps of the org admin service below the routes: what a role change writes together, what an
// invite writes and says, and the exact refusals. Written for the stage 7 mutation survivors of orgAdminService.js
// (ownership, tenancy, member management).
import { afterEach, describe, expect, it, vi } from 'vitest'

import { env } from '../src/config/index.js'
import { ActivityLog } from '../src/models/Logs.js'
import Organization from '../src/models/Organization.js'
import RevokedUser from '../src/models/RevokedUser.js'
import User from '../src/models/User.js'
import { resetEmailTransport } from '../src/services/emailService.js'
import { getOrg, inviteMember, listMembers, updateMemberRole, updateProfile } from '../src/services/orgAdminService.js'
import { seedOrg } from './helpers.js'

const original = { emailEnabled: env.emailEnabled, nodeEnv: env.nodeEnv }
afterEach(() => {
  Object.assign(env, original)
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  resetEmailTransport()
})
const actor = (ctx, role = 'owner') => ({ id: String(ctx.users[role]._id), orgId: String(ctx.org._id), role })
let n = 0
const addr = () => `org-admin-unit-${++n}-${Date.now()}@example.test`

describe('getOrg and listMembers', () => {
  it('getOrg gives the org, and refuses an unknown one in words', async () => {
    const ctx = await seedOrg('Get org')
    expect((await getOrg(String(ctx.org._id))).name).toBe(ctx.org.name)
    expect(await getOrg('64b7f0f0f0f0f0f0f0f0f0f0').catch((e) => e)).toMatchObject({
      status: 404,
      message: 'Organization not found.',
    })
  })

  it('listMembers: this org only, oldest first, and only the fields the page shows', async () => {
    const ctx = await seedOrg('List members')
    await seedOrg('Other members')
    const people = await listMembers(String(ctx.org._id))
    expect(people).toHaveLength(4)
    expect(people.every((p) => String(p.orgId ?? ctx.org._id) === String(ctx.org._id))).toBe(true)
    const times = people.map((p) => p.createdAt.getTime())
    expect(times).toEqual([...times].sort((a, b) => a - b))
    const plain = people[0].toObject()
    expect(Object.keys(plain).sort()).toEqual(['_id', 'createdAt', 'email', 'isEmailVerified', 'name', 'role'])
  })
})

describe('updateMemberRole', () => {
  it('refuses to assign owner in words, before anything else (even on yourself)', async () => {
    const ctx = await seedOrg('Role owner')
    const err = await updateMemberRole(actor(ctx), String(ctx.users.owner._id), 'owner').catch((e) => e)
    expect(err).toMatchObject({
      status: 400,
      code: 'CANNOT_ASSIGN_OWNER',
      message: 'Ownership is transferred separately, not assigned like a role.',
    })
  })

  it('refuses a change of your own role in words', async () => {
    const ctx = await seedOrg('Role self')
    const err = await updateMemberRole(actor(ctx, 'admin'), String(ctx.users.admin._id), 'manager').catch((e) => e)
    expect(err).toMatchObject({ status: 403 })
    expect(err.message).toMatch(/change your own role/)
  })

  it('changes the role, refuses their old tokens, and writes what it did, all together', async () => {
    const ctx = await seedOrg('Role change')
    const out = await updateMemberRole(actor(ctx), String(ctx.users.member._id), 'manager')
    expect(out.role).toBe('manager')
    expect((await User.findById(ctx.users.member._id)).role).toBe('manager')
    expect(await RevokedUser.findOne({ userId: ctx.users.member._id })).toMatchObject({ role: 'manager' })
    const entry = await ActivityLog.findOne({ orgId: ctx.org._id, action: 'member_role_change' })
    expect(entry.message).toBe(`Changed the role of ${ctx.users.member.name} from member to manager`)
    expect(String(entry.entityId)).toBe(String(ctx.users.member._id))
  })

  it('a failure at the audit write undoes the role and the revocation', async () => {
    const ctx = await seedOrg('Role atomic')
    const real = ActivityLog.create.bind(ActivityLog)
    vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
      await real(...args)
      throw new Error('boom after the audit entry')
    })
    await expect(updateMemberRole(actor(ctx), String(ctx.users.member._id), 'manager')).rejects.toThrow('boom')
    vi.restoreAllMocks()
    expect((await User.findById(ctx.users.member._id)).role).toBe('member')
    expect(await RevokedUser.exists({ userId: ctx.users.member._id })).toBeFalsy()
    expect(await ActivityLog.exists({ orgId: ctx.org._id, action: 'member_role_change' })).toBeFalsy()
  })

  it('does not reach a member of another org', async () => {
    const mine = await seedOrg('Role mine')
    const theirs = await seedOrg('Role theirs')
    const err = await updateMemberRole(actor(mine), String(theirs.users.member._id), 'manager').catch((e) => e)
    expect(err).toMatchObject({ status: 404 })
    expect((await User.findById(theirs.users.member._id)).role).toBe('member')
  })
})

describe('inviteMember', () => {
  it('refuses a known address in words', async () => {
    const ctx = await seedOrg('Invite taken')
    const err = await inviteMember(actor(ctx), { email: ctx.users.member.email, role: 'member' }).catch((e) => e)
    expect(err).toMatchObject({
      status: 400,
      code: 'EMAIL_TAKEN',
      message: 'An account with this email already exists.',
    })
  })

  it('stores the invite and its audit entry together, naming the invite, never the link', async () => {
    const ctx = await seedOrg('Invite store')
    env.emailEnabled = false
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const email = addr()
    const out = await inviteMember(actor(ctx), { email, role: 'manager' })
    expect(out.inviteUrl).toMatch(/^\/invite\/[0-9a-f]{64}$/)
    const org = await Organization.findById(ctx.org._id).select('+inviteTokens')
    const invite = org.inviteTokens.find((i) => i.email === email)
    expect(invite).toMatchObject({ role: 'manager' })
    expect(invite.tokenHash).not.toContain(out.inviteUrl.slice(8))
    const entry = await ActivityLog.findOne({ orgId: ctx.org._id, action: 'member_invite' })
    expect(entry.message).toBe(`Invited ${email} as manager`)
    expect(String(entry.entityId)).toBe(String(invite._id))
    expect(entry.message).not.toContain(out.inviteUrl.slice(8))
    expect(log).toHaveBeenCalledTimes(1)
    expect(log.mock.calls[0][0]).toBe(`[orgAdminService] Invite link for ${email}: ${out.inviteUrl}`)
  })

  it('production never prints the link; the response still carries it while email is off', async () => {
    const ctx = await seedOrg('Invite prod')
    env.emailEnabled = false
    env.nodeEnv = 'production'
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const out = await inviteMember(actor(ctx), { email: addr(), role: 'member' })
    expect(out.inviteUrl).toMatch(/^\/invite\//)
    expect(log).not.toHaveBeenCalled()
  })

  it('with email on and the mail not sent, the admin gets the link; and nothing is printed', async () => {
    const ctx = await seedOrg('Invite mail down')
    env.emailEnabled = true
    vi.stubEnv('EMAIL_TRANSPORT', 'smtp')
    vi.stubEnv('SMTP_HOST', '127.0.0.1')
    vi.stubEnv('SMTP_PORT', '1')
    resetEmailTransport()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const out = await inviteMember(actor(ctx), { email: addr(), role: 'member' })
    expect(out.inviteUrl).toMatch(/^\/invite\/[0-9a-f]{64}$/)
    expect(log).not.toHaveBeenCalled()
  })

  it('a failure at the audit write leaves no invite behind', async () => {
    const ctx = await seedOrg('Invite atomic')
    env.emailEnabled = false
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const real = ActivityLog.create.bind(ActivityLog)
    vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
      await real(...args)
      throw new Error('boom after the audit entry')
    })
    const email = addr()
    await expect(inviteMember(actor(ctx), { email, role: 'member' })).rejects.toThrow('boom')
    vi.restoreAllMocks()
    expect(
      (await Organization.findById(ctx.org._id).select('+inviteTokens')).inviteTokens.some((i) => i.email === email),
    ).toBe(false)
    expect(await ActivityLog.exists({ orgId: ctx.org._id, action: 'member_invite' })).toBeFalsy()
  })
})

describe('updateProfile', () => {
  it('gives the new profile back, refuses an invalid one, and an unknown account in words', async () => {
    const ctx = await seedOrg('Profile')
    const out = await updateProfile(String(ctx.users.member._id), {
      name: 'New Name',
      avatarUrl: 'https://x.test/a.png',
    })
    expect(out.name).toBe('New Name')
    await expect(updateProfile(String(ctx.users.member._id), { name: 'x'.repeat(121) })).rejects.toThrow(
      /maxlength|longer/i,
    )
    expect((await User.findById(ctx.users.member._id)).name).toBe('New Name')
    expect(await updateProfile('64b7f0f0f0f0f0f0f0f0f0f0', { name: 'Ghost' }).catch((e) => e)).toMatchObject({
      status: 404,
      message: 'Account not found.',
    })
  })
})
