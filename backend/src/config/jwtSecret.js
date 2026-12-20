// @ts-check
// Decides the JWT signing secret at boot: only tests may use a short one, only development may do without, and nobody may use a published one.
import { randomBytes } from 'node:crypto'

/** Strings printed in this repository (.env.example, an old compose default): anyone who has read it could sign an owner token. */
export const PLACEHOLDER_SECRETS = ['change-me-access-secret', 'dev-only-compose-secret-change-me']

const MIN_LENGTH = 32

/**
 * @param {string} nodeEnv `NODE_ENV`; an unknown value is treated as production, never as a test.
 * @param {string | undefined} raw `JWT_ACCESS_SECRET` as given.
 * @returns {{ secret: string, generated: boolean }}
 */
export function resolveJwtSecret(nodeEnv, raw) {
  const given = raw ?? ''
  if (nodeEnv === 'test') {
    if (!given) throw new Error('Missing required environment variables: JWT_ACCESS_SECRET')
    return { secret: given, generated: false }
  }
  // Development with nothing set: a random secret for this process (sessions end on restart; set one in .env to keep them).
  if (!given && nodeEnv === 'development') return { secret: randomBytes(32).toString('hex'), generated: true }
  if (given.length < MIN_LENGTH || PLACEHOLDER_SECRETS.includes(given)) {
    // The message never includes the secret.
    throw new Error(
      `JWT_ACCESS_SECRET must be at least ${MIN_LENGTH} characters, and not a placeholder, unless NODE_ENV=test` +
        (nodeEnv === 'development' ? ' (leave it unset in development to get a generated one).' : '.'),
    )
  }
  return { secret: given, generated: false }
}
