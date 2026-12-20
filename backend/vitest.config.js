// Test runner config: env for config/index.js's boot check, one in-memory Mongo per file.
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.js'],
    setupFiles: ['./tests/setup.js'],
    // config/index.js throws at import if these are missing. dotenv never
    // overrides a var that's already set, so a developer's backend/.env can't
    // leak into tests.
    env: {
      NODE_ENV: 'test',
      MONGO_URI: 'mongodb://unused-tests-connect-in-setup',
      JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef0123',
      CLIENT_ORIGIN: 'http://localhost:5173',
      // The role matrix fires hundreds of requests per file — well past the
      // production limit of 100/min.
      RATE_LIMIT_MAX: '1000000',
    },
    // Files share one mongod binary download on first run; serialising them
    // avoids racing that download and keeps output readable.
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 120_000,
    // `npm run test:coverage`. Scoped to the logic layers; routes are thin
    // wiring exercised through these same HTTP tests.
    coverage: {
      provider: 'v8',
      include: ['src/services/**', 'src/policies/**', 'src/utils/**', 'src/middleware/**', 'src/routes/**'],
      reporter: ['text', 'json-summary'],
      // CI gate (the backend job runs test:coverage): src/services line coverage was 99.65% when this was
      // set (S1.6); this is that minus 1. Raise it with coverage, never lower it to make a change pass.
      thresholds: {
        'src/services/**': { lines: 98.65 },
        // Phase 5: measured 98.99% and 100% (docs/evidence/baseline/backend-coverage-phase5.txt); raise, never lower.
        'src/middleware/**': { lines: 95 },
        'src/routes/**': { lines: 95 },
      },
    },
  },
})
