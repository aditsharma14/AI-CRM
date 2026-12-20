// DEMO_MODE (ADR 0032): what a signed-in visitor of a demo organisation may not do (403 DEMO_READ_ONLY), what stays on,
// that a normal organisation on the same server is untouched, and that the demo organisations cannot see each other.
import jwt from 'jsonwebtoken'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import app from '../src/app.js'
import { env } from '../src/config/index.js'
import { Lead } from '../src/models/CRM.js'
import Deal from '../src/models/Deal.js'
import User from '../src/models/User.js'
import { seedDemo } from '../src/services/demoSeedService.js'
import { bearer, seedOrg } from './helpers.js'

const PASSWORDS = {
  DEMO_PASSWORD_OWNER: 'owner-demo-pass-1',
  DEMO_PASSWORD_ADMIN: 'admin-demo-pass-1',
  DEMO_PASSWORD_MANAGER: 'manager-demo-pass-1',
  DEMO_PASSWORD_MEMBER: 'member-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_OWNER: 'nw-owner-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_MANAGER: 'nw-manager-demo-pass-1',
  DEMO_PASSWORD_NORTHWIND_MEMBER: 'nw-member-demo-pass-1',
}
const SMALL = { leads: 12, companies: 4, contacts: 8, deals: 10, activities: 10, notes: 8 }

let nimbus // { orgId, token per role }
let northwind
let normal // an ordinary org on the same server
let saved

async function login(email, password) {
  const res = await request(app).post('/api/v1/auth/login').send({ email, password })
  expect(res.status).toBe(200)
  return { token: res.body.data.accessToken, user: res.body.data.user, cookie: res.headers['set-cookie'] }
}

beforeAll(async () => {
  saved = { demoMode: env.demoMode }
  env.demoMode = true
  const result = await seedDemo({ env: { DEMO_MODE: 'true', NODE_ENV: 'test', ...PASSWORDS }, counts: SMALL })
  const org = (name) => result.orgs.find((o) => o.name === name)
  const roles = async (slug, list, pw) =>
    Object.fromEntries(
      await Promise.all(list.map(async (role) => [role, await login(`${role}@${slug}-demo.example.com`, pw[role])])),
    )
  nimbus = {
    ...org('Nimbus Demo Co'),
    as: await roles('nimbus', ['owner', 'admin', 'manager', 'member'], {
      owner: PASSWORDS.DEMO_PASSWORD_OWNER,
      admin: PASSWORDS.DEMO_PASSWORD_ADMIN,
      manager: PASSWORDS.DEMO_PASSWORD_MANAGER,
      member: PASSWORDS.DEMO_PASSWORD_MEMBER,
    }),
  }
  northwind = {
    ...org('Northwind Demo'),
    as: await roles('northwind', ['owner', 'manager', 'member'], {
      owner: PASSWORDS.DEMO_PASSWORD_NORTHWIND_OWNER,
      manager: PASSWORDS.DEMO_PASSWORD_NORTHWIND_MANAGER,
      member: PASSWORDS.DEMO_PASSWORD_NORTHWIND_MEMBER,
    }),
  }
  normal = await seedOrg('Normal')
})
afterAll(() => Object.assign(env, saved))

const denied = (res, what) => {
  expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(403)
  expect(res.body).toMatchObject({ success: false, data: null, error: { code: 'DEMO_READ_ONLY' } })
  expect(res.body.error.message).toMatch(/demo/i)
}

const csv = (rows) =>
  `name,email\n${Array.from({ length: rows }, (_, i) => `Lead ${i},l${i}@example.com`).join('\n')}\n`
const upload = (token, rows) =>
  request(app).post('/api/v1/imports?resource=lead').set(bearer(token)).set('Content-Type', 'text/csv').send(csv(rows))

describe('the demo claim', () => {
  it('login signs it into the access token for a demo org, and refresh keeps it', async () => {
    const claims = jwt.decode(nimbus.as.owner.token)
    expect(claims).toMatchObject({ role: 'owner', demo: true })
    const res = await request(app).post('/api/v1/auth/refresh').set('Cookie', nimbus.as.owner.cookie)
    expect(res.status).toBe(200)
    expect(jwt.decode(res.body.data.accessToken)).toMatchObject({ demo: true })
  })

  it('a normal organisation gets no demo claim', async () => {
    const password = 'a-normal-password-1'
    const user = await User.create({
      orgId: normal.org._id,
      name: 'Nora',
      email: 'nora@normal-org.example.com',
      password,
      role: 'owner',
      isEmailVerified: true,
    })
    const { token } = await login(user.email, password)
    expect(jwt.decode(token).demo).toBeUndefined()
  })

  it('with DEMO_MODE off, even a demo org’s token is not restricted', async () => {
    env.demoMode = false
    try {
      const res = await request(app)
        .patch('/api/v1/org')
        .set(bearer(nimbus.as.owner.token))
        .send({ name: 'Nimbus Demo Co' })
      expect(res.status).toBe(200)
    } finally {
      env.demoMode = true
    }
  })
})

describe('a demo visitor may not change who can sign in, or the workspace’s settings', () => {
  const o = () => bearer(nimbus.as.owner.token)

  it('password change', async () => {
    denied(
      await request(app)
        .patch('/api/v1/org/me/password')
        .set(o())
        .send({ currentPassword: PASSWORDS.DEMO_PASSWORD_OWNER, newPassword: 'a-brand-new-password-9' }),
      'password',
    )
    const user = await User.findOne({ email: 'owner@nimbus-demo.example.com' }).select('+password')
    expect(await user.comparePassword(PASSWORDS.DEMO_PASSWORD_OWNER)).toBe(true)
  })

  it('the profile: name and avatar (a demo account is shared by every visitor; audit R1-19)', async () => {
    const before = await User.findOne({ email: 'owner@nimbus-demo.example.com' })
    denied(await request(app).patch('/api/v1/org/me').set(o()).send({ name: 'Defaced by a visitor' }), 'profile name')
    denied(
      await request(app).patch('/api/v1/org/me').set(o()).send({ avatarUrl: 'https://evil.example/x.png' }),
      'profile avatar',
    )
    const after = await User.findOne({ email: 'owner@nimbus-demo.example.com' })
    expect(after.name).toBe(before.name)
    expect(after.avatarUrl).toBe(before.avatarUrl)
  })

  it('an email cannot be changed through the profile either (the field is not accepted)', async () => {
    await request(app).patch('/api/v1/org/me').set(o()).send({ email: 'mallory@example.com' })
    expect(await User.countDocuments({ email: 'mallory@example.com' })).toBe(0)
  })

  it('role changes, invites and removing members', async () => {
    const member = await User.findOne({ email: 'member@nimbus-demo.example.com' })
    denied(
      await request(app).patch(`/api/v1/org/members/${member._id}/role`).set(o()).send({ role: 'manager' }),
      'role',
    )
    denied(
      await request(app).post('/api/v1/org/members/invite').set(o()).send({ email: 'x@example.com', role: 'member' }),
      'invite',
    )
    denied(await request(app).delete(`/api/v1/org/members/${member._id}`).set(o()), 'remove')
    expect((await User.findById(member._id)).role).toBe('member')
  })

  it('org profile, teams, pipeline stages and email templates', async () => {
    denied(await request(app).patch('/api/v1/org').set(o()).send({ name: 'Renamed' }), 'org profile')
    denied(await request(app).post('/api/v1/org/teams').set(o()).send({ name: 'Team' }), 'team create')
    denied(await request(app).patch('/api/v1/org/pipeline-stages').set(o()).send({ stages: [] }), 'stages')
    denied(
      await request(app).post('/api/v1/org/email-templates').set(o()).send({ name: 'T', subject: 's', body: 'b' }),
      'template create',
    )
  })

  it('webhooks: create, edit, delete, rotate, purge, redeliver (reading them stays on)', async () => {
    const list = await request(app).get('/api/v1/integrations/webhooks').set(o())
    expect(list.status).toBe(200)
    expect(list.body.data).toHaveLength(2)
    const id = list.body.data[0]._id ?? list.body.data[0].id
    denied(
      await request(app)
        .post('/api/v1/integrations/webhooks')
        .set(o())
        .send({ url: 'https://example.com/h', events: ['*'] }),
      'webhook create',
    )
    denied(
      await request(app).patch(`/api/v1/integrations/webhooks/${id}`).set(o()).send({ active: true }),
      'webhook edit',
    )
    denied(await request(app).delete(`/api/v1/integrations/webhooks/${id}`).set(o()), 'webhook delete')
    denied(await request(app).post(`/api/v1/integrations/webhooks/${id}/rotate-secret`).set(o()).send({}), 'rotate')
    denied(await request(app).post(`/api/v1/integrations/webhooks/${id}/deliveries/purge-dead`).set(o()), 'purge')
    denied(
      await request(app).post(`/api/v1/integrations/webhooks/${id}/deliveries/${id}/redeliver`).set(o()),
      'redeliver',
    )
  })

  it('imports over 500 rows (500 and under still work)', async () => {
    denied(await upload(nimbus.as.owner.token, 501), 'import 501')
    expect((await upload(nimbus.as.owner.token, 500)).status).toBe(201)
  })

  it('forgot-password for a demo account sends nothing and sets no token (the answer looks the same)', async () => {
    const res = await request(app).post('/api/v1/auth/forgot-password').send({ email: 'owner@nimbus-demo.example.com' })
    expect(res.status).toBe(200)
    const user = await User.findOne({ email: 'owner@nimbus-demo.example.com' }).select('+passwordResetTokenHash')
    expect(user.passwordResetTokenHash).toBeUndefined()
  })
})

describe('what stays on, so a visitor can try the product', () => {
  it('create, edit and move a deal; create a lead; the chat is not blocked by the demo guard', async () => {
    const t = bearer(nimbus.as.owner.token)
    const lead = await request(app).post('/api/v1/leads').set(t).send({ name: 'Try-it lead' })
    expect(lead.status).toBe(201)
    expect(
      (await request(app).patch(`/api/v1/leads/${lead.body.data._id}`).set(t).send({ name: 'Edited' })).status,
    ).toBe(200)
    const deal = await Deal.findOne({ orgId: nimbus.orgId, stageKey: 'new' })
    const moved = await request(app)
      .patch(`/api/v1/deals/${deal._id}/move-stage`)
      .set(t)
      .send({ stageKey: 'qualified' })
    expect(moved.status).toBe(200)
    const chat = await request(app).post('/api/v1/ai/chat').set(t).send({ message: 'hello' })
    expect(chat.body.error?.code).not.toBe('DEMO_READ_ONLY')
    // The profile is not here any more: a demo account is shared, so its name is not for visitors to change (R1-19).
  })
})

describe('a normal organisation on the same server is unaffected', () => {
  it('every route above works for its owner', async () => {
    const t = bearer(normal.tokens.owner)
    expect((await request(app).patch('/api/v1/org').set(t).send({ name: 'Normal renamed' })).status).toBe(200)
    expect(
      (
        await request(app)
          .post('/api/v1/org/members/invite')
          .set(t)
          .send({ email: 'new@normal-org.example.com', role: 'member' })
      ).status,
    ).toBe(201)
    expect((await request(app).post('/api/v1/org/teams').set(t).send({ name: 'Team' })).status).toBe(201)
    expect(
      (await request(app).post('/api/v1/org/email-templates').set(t).send({ name: 'T', subject: 's', body: 'b' }))
        .status,
    ).toBe(201)
    expect((await upload(normal.tokens.owner, 600)).status).toBe(201)
  })
})

describe('rate limits are stricter for a demo org', () => {
  it('the demo limit is what the limiter reports, and a normal user keeps the ordinary one', async () => {
    const saveMax = env.demoRateLimitMax
    env.demoRateLimitMax = 3
    try {
      const hit = (token) => request(app).get('/api/v1/org').set(bearer(token))
      const first = await hit(nimbus.as.member.token)
      expect(first.headers['ratelimit-limit']).toBe('3')
      await hit(nimbus.as.member.token)
      await hit(nimbus.as.member.token)
      const fourth = await hit(nimbus.as.member.token)
      expect([fourth.status, fourth.body.error.code]).toEqual([429, 'RATE_LIMITED'])
      const ordinary = await hit(normal.tokens.member)
      expect(ordinary.status).toBe(200)
      expect(ordinary.headers['ratelimit-limit']).toBe(String(env.rateLimitMax))
    } finally {
      env.demoRateLimitMax = saveMax
    }
  })
})

describe('the two demo organisations cannot see each other', () => {
  it('Nimbus’s owner gets 404, never data or 403, for a Northwind record on every :id route', async () => {
    const t = bearer(nimbus.as.owner.token)
    const deal = await Deal.findOne({ orgId: northwind.orgId })
    const lead = await Lead.findOne({ orgId: northwind.orgId })
    const routes = [
      ['get', `/api/v1/leads/${lead._id}`],
      ['patch', `/api/v1/leads/${lead._id}`, { name: 'x' }],
      ['delete', `/api/v1/leads/${lead._id}`],
      ['post', `/api/v1/leads/${lead._id}/convert`],
      ['get', `/api/v1/deals/${deal._id}`],
      ['patch', `/api/v1/deals/${deal._id}`, { title: 'x' }],
      ['patch', `/api/v1/deals/${deal._id}/move-stage`, { stageKey: 'qualified' }],
      ['delete', `/api/v1/deals/${deal._id}`],
    ]
    for (const [method, path, body] of routes) {
      const res = await request(app)[method](path).set(t).send(body)
      expect(res.status, `${method} ${path}`).toBe(404)
      expect(res.body.error.code).toBe('NOT_FOUND')
    }
    expect(await Lead.findById(lead._id)).not.toBeNull()
    expect(await Deal.findById(deal._id)).not.toBeNull()
  })

  it('and the lists only ever hold the caller’s own org', async () => {
    const t = bearer(northwind.as.owner.token)
    const leads = await request(app).get('/api/v1/leads?limit=100').set(t)
    expect(leads.body.data.length).toBeGreaterThan(0)
    for (const l of leads.body.data) expect(String(l.orgId)).toBe(String(northwind.orgId))
  })
})

describe('the login page’s "Try as" accounts', () => {
  const saveEnv = {}
  beforeAll(() => {
    for (const [k, v] of Object.entries(PASSWORDS)) {
      saveEnv[k] = process.env[k]
      process.env[k] = v
    }
  })
  afterAll(() => {
    for (const [k, v] of Object.entries(saveEnv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  it('offers owner, manager and member of the first org, and each really signs in', async () => {
    const res = await request(app).get('/api/v1/auth/demo')
    expect(res.status).toBe(200)
    expect(res.body.data.enabled).toBe(true)
    expect(res.body.data.accounts.map((a) => a.role)).toEqual(['owner', 'manager', 'member'])
    for (const a of res.body.data.accounts) {
      expect(a.email).toMatch(/@nimbus-demo\.example\.com$/)
      const signIn = await request(app).post('/api/v1/auth/login').send({ email: a.email, password: a.password })
      expect(signIn.status).toBe(200)
    }
  })

  it('never lists the admin or the other organisation, and says nothing when DEMO_MODE is off', async () => {
    const on = JSON.stringify((await request(app).get('/api/v1/auth/demo')).body)
    expect(on).not.toMatch(/admin@|northwind/)
    env.demoMode = false
    try {
      const off = await request(app).get('/api/v1/auth/demo')
      expect(off.body.data).toEqual({ enabled: false, accounts: [] })
      expect(JSON.stringify(off.body)).not.toContain(PASSWORDS.DEMO_PASSWORD_OWNER)
    } finally {
      env.demoMode = true
    }
  })
})
