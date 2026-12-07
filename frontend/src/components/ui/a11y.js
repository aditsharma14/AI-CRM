// Developer-facing accessibility warnings: console.error in development and tests (where tests/setup.js turns any
// into a failure), silent in production, and never a throw: a missing label must not take a page down.
export function reportA11y(message) {
  if (import.meta.env.DEV) console.error(`[a11y] ${message}`)
}
