// Vitest config for Stryker only: the base config with `include` narrowed to the tests that cover the mutation targets.
import { defineConfig } from 'vitest/config'

import base from './vitest.config.js'

// mergeConfig would concatenate the two `include` lists and run all 83 files, so the test block is spread by hand.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    globalSetup: ['./scripts/stryker-bridge.js'],
    // MUTATION_TESTS (space-separated paths) narrows one per-file run; unset, the list below is the weekly job.
    include: process.env.MUTATION_TESTS
      ? process.env.MUTATION_TESTS.split(' ')
      : [
          'tests/ownership.matrix.test.js',
          'tests/ownership.unit.test.js',
          'tests/other-resources.test.js',
          'tests/membership.unit.test.js',
          'tests/org-admin.test.js',
          'tests/references.unit.test.js',
          'tests/cross-org-refs.test.js',
          'tests/rate-limit-shared.test.js',
          'tests/properties/limiter.property.test.js',
          'tests/idempotency.test.js',
          'tests/outbox.test.js',
          'tests/webhook-crypto.test.js',
          'tests/ssrf.test.js',
          'tests/ssrf-host.test.js',
          'tests/dependents-race.test.js',
          'tests/lead-convert.test.js',
          'tests/auth.test.js',
          'tests/reset-token-race.test.js',
          'tests/agent.test.js',
          'tests/auth-recovery-details.test.js',
          'tests/leads-service-details.test.js',
          'tests/cascade-delete.test.js',
          'tests/agent-proposal-view.test.js',
          'tests/email-verification.test.js',
          'tests/email-takeover.test.js',
          'tests/credential-version.test.js',
          'tests/forgot-password-timing.test.js',
        ],
  },
})
