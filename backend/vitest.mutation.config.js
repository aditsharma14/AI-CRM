// Vitest config for Stryker only: the base config with `include` narrowed to the tests that cover the mutation targets.
import { defineConfig } from 'vitest/config'

import base from './vitest.config.js'

// mergeConfig would concatenate the two `include` lists and run all 83 files, so the test block is spread by hand.
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    globalSetup: ['./scripts/stryker-bridge.js'],
    include: [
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
    ],
  },
})
