// @ts-check
// Playwright: one Chromium run against a throwaway API (in-memory Mongo), the AI service on the fake provider and its
// own Vite dev server, on ports dev servers don't use.
import { defineConfig, devices } from '@playwright/test'

import { assertTaskkillOnPath } from './e2e-support/windows-path-guard.mjs'

assertTaskkillOnPath()

const API_PORT = 5055
const WEB_PORT = 5175
const AI_PORT = 5057
// Shared by the API and the AI service it calls; e2e only.
const AI_TOKEN = 'e2e-internal-token-0123456789'
const WEB_ORIGIN = `http://localhost:${WEB_PORT}`

export default defineConfig({
  testDir: './e2e',
  // One flow that shares nothing between runs; serial keeps output readable.
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  // A hang must end a run, not hold it for half an hour: one test gets 60 s, the whole run 10 minutes (it takes ~2).
  timeout: 60_000,
  globalTimeout: 600_000,
  globalTeardown: './e2e-support/e2e-teardown.mjs',
  retries: 0,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: WEB_ORIGIN,
    // A failure keeps its trace, a screenshot and a video; the servers' output is in e2e-logs/last-run.log (run-e2e.mjs).
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      // The AI service with the fake provider: deterministic, offline, free.
      command: 'node ../scripts/ai-serve.mjs',
      url: `http://127.0.0.1:${AI_PORT}/health`,
      env: { AI_PORT: String(AI_PORT), AI_INTERNAL_TOKEN: AI_TOKEN, AI_PROVIDER: 'fake' },
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 60_000,
    },
    {
      command: 'node ../backend/scripts/e2e-server.js',
      url: `http://localhost:${API_PORT}/health`,
      env: {
        E2E_API_PORT: String(API_PORT),
        E2E_CLIENT_ORIGIN: WEB_ORIGIN,
        E2E_AI_PORT: String(AI_PORT),
        E2E_AI_TOKEN: AI_TOKEN,
      },
      // Never reuse: a developer's own API on this port would mean real data.
      reuseExistingServer: false,
      stdout: 'pipe',
      stderr: 'pipe',
      // The first run downloads a mongod binary (~70 MB).
      timeout: 180_000,
    },
    {
      // --bypass-lock: Vite 8 refuses a second dev server for the project, and a developer's own `npm run dev` (:5173)
      // must not stop e2e, which has its own port and proxy target.
      command: `npx vite --port ${WEB_PORT} --strictPort --bypass-lock`,
      url: WEB_ORIGIN,
      env: { VITE_PROXY_TARGET: `http://localhost:${API_PORT}` },
      reuseExistingServer: false,
      // Cold starts under load (e.g. right after the unit suites) have taken over 60s.
      timeout: 120_000,
    },
  ],
})
