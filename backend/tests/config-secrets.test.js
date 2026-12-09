// In production the backend refuses to boot with a missing, short or placeholder JWT_ACCESS_SECRET or LOGIN_THROTTLE_KEY.
import { afterEach, describe, expect, it, vi } from 'vitest'

const STRONG = 'k'.repeat(32)
const THROTTLE = 'x'.repeat(32)

/** Imports config/index.js fresh, with these env vars on top of the test env. */
async function bootWith(vars) {
  vi.resetModules()
  // A valid throttle key unless the test says otherwise, so each test below fails (or not) for its own variable.
  for (const [key, value] of Object.entries({ LOGIN_THROTTLE_KEY: THROTTLE, ...vars })) vi.stubEnv(key, value)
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
  it.each(['development', 'test'])('%s accepts the dev default', async (nodeEnv) => {
    const { env } = await bootWith({ NODE_ENV: nodeEnv, JWT_ACCESS_SECRET: 'dev-only-compose-secret-change-me' })
    expect(env.nodeEnv).toBe(nodeEnv)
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
