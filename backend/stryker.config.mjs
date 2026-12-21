// Mutation testing (manual, and a weekly gate in weekly.yml: total and per-file floors; never a per-push gate): `npm run mutation` (all targets) or
// `npm run mutation -- --mutate src/policies/ownership.js`. Incremental: the previous result is reused, so a rerun
// tests only mutants whose code or tests changed. docs/testing.md has the scores and the accepted survivors.
/** @type {import('@stryker-mutator/api/core').PartialStrykerOptions} */
export default {
  testRunner: 'vitest',
  plugins: ['@stryker-mutator/vitest-runner'],
  mutate: [
    'src/policies/*.js',
    'src/middleware/rateLimit.js',
    'src/middleware/idempotency.js',
    'src/services/outboxService.js',
    'src/utils/webhookCrypto.js',
    'src/utils/ssrf.js',
    'src/utils/ssrfHost.js',
    'src/services/leadsService.js',
    'src/services/authRecoveryService.js',
    'src/services/agentProposalView.js',
  ],
  coverageAnalysis: 'perTest',
  incremental: true,
  incrementalFile: 'reports/stryker-incremental.json',
  reporters: ['clear-text', 'json', 'html'],
  jsonReporter: { fileName: 'reports/mutation/mutation.json' },
  htmlReporter: { fileName: 'reports/mutation/index.html' },
  timeoutMS: 60000,
  dryRunTimeoutMinutes: 15,
  concurrency: 2,
  // Only the tests that exercise the targets (the whole suite takes 4+ minutes per pass). Stryker works on a COPY in
  // .stryker-tmp (git-ignored), never on the working tree: `git status` is clean after a run.
  vitest: { configFile: 'vitest.mutation.config.js' },
  ignoreStatic: true,
  // The weekly CI job (docs/testing.md#mutation-testing) fails below this total score. The four security-critical
  // files (ssrf, idempotency, ownership, outbox) are each at or above it as of Phase 5 (docs/evidence/mutation/).
  thresholds: { high: 95, low: 90, break: 90 },
}
