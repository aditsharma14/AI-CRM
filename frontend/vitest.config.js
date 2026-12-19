// Unit/component test runner: jsdom + RTL, network mocked by MSW (tests/setup.js). e2e/ is Playwright's.
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}', 'tests/**/*.test.{js,jsx}'],
    setupFiles: ['./tests/setup.js'],
    // `npm run test:coverage`: all of src (pages included) except the Pages demo's MSW data, tests and stories.
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      exclude: ['src/demo/**', 'src/**/*.test.{js,jsx}', 'src/**/*.stories.{js,jsx}', 'src/main.jsx'],
      reporter: ['text', 'json-summary'],
      // Measured in Phase 5: 94.47% lines, 87.54% branches (docs/evidence/baseline/frontend-coverage-phase5.txt). Raise with coverage, never lower.
      thresholds: { lines: 90, branches: 85 },
    },
  },
})
