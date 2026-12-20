// In production the backend refuses to boot with a missing, short or placeholder JWT_ACCESS_SECRET or LOGIN_THROTTLE_KEY.
import { readFileSync } from 'node:fs'

import { afterEach, describe, expect, it, vi } from 'vitest'
import YAML from 'yaml'

const STRONG = 'k'.repeat(32)
const THROTTLE = 'x'.repeat(32)
const WEBHOOK_KEY = 'ab'.repeat(32)

/** Imports config/index.js fresh, with these env vars on top of the test env. */
async function bootWith(vars) {
  vi.resetModules()
  // A valid throttle key and webhook key unless the test says otherwise, so each test below fails (or not) for its own variable.
  for (const [key, value] of Object.entries({ LOGIN_THROTTLE_KEY: THROTTLE, WEBHOOK_SECRET_KEY: WEBHOOK_KEY, ...vars }))
    vi.stubEnv(key, value)
  return import('../src/config/index.js')
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

describe('JWT_ACCESS_SECRET in production', () => {
  it.each([
    ['missing', ''],
    ['31 characters', 'k'.repeat(31)],
    ['the docker-compose dev default', 'dev-only-compose-secret-change-me'],
    ['the .env.example placeholder', 'change-me-access-secret'],
  ])('%s -> refuses to start', async (_, secret) => {
    await expect(bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: secret })).rejects.toThrow(/JWT_ACCESS_SECRET/)
  })

  it('never puts the secret in the error', async () => {
    const secret = 'dev-only-compose-secret-change-me'
    await expect(bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: secret })).rejects.toThrow(
      expect.objectContaining({ message: expect.not.stringContaining(secret) }),
    )
  })

  it('a 32-character secret that is not a placeholder starts', async () => {
    const { env } = await bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG })
    expect(env.nodeEnv).toBe('production')
  })
})

describe('LOGIN_THROTTLE_KEY in production', () => {
  it.each([
    ['missing', ''],
    ['31 characters', 'x'.repeat(31)],
    ['the docker-compose dev default', 'dev-only-compose-throttle-key-change-me'],
    ['the .env.example placeholder', 'change-me-throttle-key'],
    ['the same as JWT_ACCESS_SECRET', STRONG],
  ])('%s -> refuses to start', async (_, key) => {
    await expect(
      bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG, LOGIN_THROTTLE_KEY: key }),
    ).rejects.toThrow(/LOGIN_THROTTLE_KEY/)
  })

  it('never puts the key in the error', async () => {
    const key = 'dev-only-compose-throttle-key-change-me'
    await expect(
      bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG, LOGIN_THROTTLE_KEY: key }),
    ).rejects.toThrow(expect.objectContaining({ message: expect.not.stringContaining(key) }))
  })

  it('a separate 32-character key starts, and is the one the throttle uses', async () => {
    const { env } = await bootWith({ NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG })
    expect(env.loginThrottleKey).toBe(THROTTLE)
  })

  it.each(['development', 'test'])('%s needs none: a dev default that is not the JWT secret', async (nodeEnv) => {
    const { env } = await bootWith({ NODE_ENV: nodeEnv, JWT_ACCESS_SECRET: STRONG, LOGIN_THROTTLE_KEY: '' })
    expect(env.loginThrottleKey).toBeTruthy()
    expect(env.loginThrottleKey).not.toBe(STRONG)
  })
})

describe('outside production', () => {
  // Development no longer accepts the published default (audit R1-02, tested below); only the test environment does.
  it('test accepts any fixed secret, short or a placeholder', async () => {
    const { env } = await bootWith({ NODE_ENV: 'test', JWT_ACCESS_SECRET: 'dev-only-compose-secret-change-me' })
    expect(env.nodeEnv).toBe('test')
  })
})

describe('AI_INTERNAL_TOKEN', () => {
  it.each([
    ['missing', undefined],
    ['15 characters', 't'.repeat(15)],
  ])('AI_ENABLED=true with the token %s -> refuses to start, in any environment', async (_, token) => {
    for (const nodeEnv of ['development', 'production']) {
      const vars = { NODE_ENV: nodeEnv, JWT_ACCESS_SECRET: STRONG, AI_ENABLED: 'true', AI_INTERNAL_TOKEN: token ?? '' }
      await expect(bootWith(vars)).rejects.toThrow(/AI_INTERNAL_TOKEN/)
      vi.resetModules()
    }
  })

  it.each(['dev-only-internal-token-change-me', 'dev-only-compose-ai-token-change-me'])(
    'the placeholder %s is refused in production, never echoed, and accepted in development',
    async (token) => {
      const vars = { JWT_ACCESS_SECRET: STRONG, AI_ENABLED: 'true', AI_INTERNAL_TOKEN: token }
      await expect(bootWith({ ...vars, NODE_ENV: 'production' })).rejects.toThrow(
        expect.objectContaining({ message: expect.stringMatching(/placeholder/) }),
      )
      await expect(bootWith({ ...vars, NODE_ENV: 'production' })).rejects.toThrow(
        expect.objectContaining({ message: expect.not.stringContaining(token) }),
      )
      vi.resetModules()
      expect((await bootWith({ ...vars, NODE_ENV: 'development' })).env.aiEnabled).toBe(true)
    },
  )

  it('AI off needs no token; AI_TIMEOUT_MS is checked', async () => {
    const { env } = await bootWith({ AI_ENABLED: 'false', AI_INTERNAL_TOKEN: '' })
    expect(env.aiEnabled).toBe(false)
    expect(env.aiTimeoutMs).toBe(90_000)
    vi.resetModules()
    await expect(bootWith({ AI_TIMEOUT_MS: '500' })).rejects.toThrow(/AI_TIMEOUT_MS/)
  })
})

describe('WEBHOOK_SECRET_KEY', () => {
  const prod = { NODE_ENV: 'production', JWT_ACCESS_SECRET: STRONG }

  it.each([
    ['missing', ''],
    ['63 characters', 'ab'.repeat(31) + 'a'],
    ['not hexadecimal', 'zz'.repeat(32)],
  ])('%s -> refuses to start in production, and never echoes the key', async (_, key) => {
    const err = await bootWith({ ...prod, WEBHOOK_SECRET_KEY: key }).catch((e) => e)
    expect(err.message).toMatch(/WEBHOOK_SECRET_KEY/)
    if (key) expect(err.message).not.toContain(key)
  })

  it('a bad key is refused outside production too (a typo is not a reason to seal under the wrong key)', async () => {
    await expect(
      bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: STRONG, WEBHOOK_SECRET_KEY: 'abc' }),
    ).rejects.toThrow(/WEBHOOK_SECRET_KEY/)
  })

  it('a 64-hex key starts, with the id k1 unless one is set; development has a built-in key', async () => {
    expect((await bootWith(prod)).env.webhookKey).toMatchObject({ id: 'k1', key: Buffer.from(WEBHOOK_KEY, 'hex') })
    expect((await bootWith({ ...prod, WEBHOOK_SECRET_KEY_ID: 'k7' })).env.webhookKey.id).toBe('k7')
    const dev = await bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: STRONG, WEBHOOK_SECRET_KEY: '' })
    expect(dev.env.webhookKey.key).toHaveLength(32)
  })

  it('a previous key is read with its id, so secrets sealed under it still open', async () => {
    const { env } = await bootWith({
      ...prod,
      WEBHOOK_SECRET_KEY_PREVIOUS: 'cd'.repeat(32),
      WEBHOOK_SECRET_KEY_PREVIOUS_ID: 'k0',
    })
    expect(env.webhookPreviousKey).toMatchObject({ id: 'k0', key: Buffer.from('cd'.repeat(32), 'hex') })
  })

  it('a malformed key id is refused', async () => {
    await expect(bootWith({ ...prod, WEBHOOK_SECRET_KEY_ID: 'Bad Id!' })).rejects.toThrow(/WEBHOOK_SECRET_KEY_ID/)
  })

  it('WEBHOOK_ALLOW_PRIVATE is refused in production and allowed in development', async () => {
    await expect(bootWith({ ...prod, WEBHOOK_ALLOW_PRIVATE: 'true' })).rejects.toThrow(/WEBHOOK_ALLOW_PRIVATE/)
    expect((await bootWith({ NODE_ENV: 'development', WEBHOOK_ALLOW_PRIVATE: 'true' })).env.webhookAllowPrivate).toBe(
      true,
    )
  })
})

describe('JWT_ACCESS_SECRET outside production and outside tests (audit R1-02)', () => {
  // The base compose file used to default the secret to a published string with NODE_ENV=development, so anyone who had
  // read the repository could forge an owner token for any org on a developer's network.
  it.each([
    ['the docker-compose placeholder', 'dev-only-compose-secret-change-me'],
    ['the .env.example placeholder', 'change-me-access-secret'],
    ['a short secret', 'short-secret'],
  ])('development with %s -> refuses to start', async (_, secret) => {
    await expect(bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: secret })).rejects.toThrow(/JWT_ACCESS_SECRET/)
  })

  it('development with no secret generates a random one per start, and never a fixed string', async () => {
    const a = (await bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: '' })).env.jwtAccessSecret
    const b = (await bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: '' })).env.jwtAccessSecret
    expect(a).toMatch(/^[0-9a-f]{64}$/)
    expect(b).toMatch(/^[0-9a-f]{64}$/)
    expect(a).not.toBe(b)
  })

  it('development with a real 32-character secret from .env uses it', async () => {
    const { env } = await bootWith({ NODE_ENV: 'development', JWT_ACCESS_SECRET: STRONG })
    expect(env.jwtAccessSecret).toBe(STRONG)
  })

  it('an unrecognised NODE_ENV is treated like production for secrets, not like a test', async () => {
    await expect(bootWith({ NODE_ENV: 'staging', JWT_ACCESS_SECRET: '' })).rejects.toThrow(/JWT_ACCESS_SECRET/)
  })

  it('the test environment keeps its fixed secret (the suites sign their own tokens)', async () => {
    const { env } = await bootWith({ NODE_ENV: 'test', JWT_ACCESS_SECRET: 'short-test-secret' })
    expect(env.jwtAccessSecret).toBe('short-test-secret')
  })
})

describe('the compose files (audit R1-02)', () => {
  const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
  const base = YAML.parse(read('docker-compose.yml'))

  it('publish the client and the api on the loopback interface only', () => {
    for (const service of ['client', 'api']) {
      for (const port of base.services[service].ports) expect(port).toMatch(/^127\.0\.0\.1:/)
    }
  })

  it('carry no default JWT secret: the api generates one, or the .env gives one', () => {
    const secret = String(base.services.api.environment.JWT_ACCESS_SECRET)
    expect(secret).not.toMatch(/dev-only|change-me/)
    expect(read('docker-compose.yml')).not.toContain('dev-only-compose-secret-change-me')
  })
})
