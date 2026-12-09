// @ts-check
// Visual regression on the GitHub Pages demo build (VITE_DEMO=true npm run build, then npm run e2e:visual): the same
// pages at 360, 768 and 1280 px in light and dark, compared with PNGs in e2e-visual/__screenshots__.
//
// Baselines are Linux-only: fonts and text rendering differ per OS, so a baseline made on Windows or macOS would fail in
// CI. They are made in the Playwright container (the `visual` job in ci.yml and the visual-baselines.yml workflow; locally
// with Docker, docs/ci.md#visual-regression). The container image tag must match @playwright/test in package.json.
import { defineConfig, devices } from '@playwright/test'

import { assertTaskkillOnPath } from './e2e-support/windows-path-guard.mjs'

assertTaskkillOnPath()

const PORT = 4176

export default defineConfig({
  testDir: './e2e-visual',
  // No platform or project suffix in the file name: there is one set of baselines, and it is Linux's.
  // VISUAL_SNAPSHOT_DIR points experiments (a Windows dry run, a threshold test) somewhere that is not committed.
  snapshotPathTemplate: `${process.env.VISUAL_SNAPSHOT_DIR ?? '{testDir}/__screenshots__'}/{arg}{ext}`,
  workers: 1,
  fullyParallel: false,
  forbidOnly: Boolean(process.env.CI),
  timeout: 120_000,
  globalTimeout: 600_000,
  globalTeardown: './e2e-support/demo-teardown.mjs',
  retries: 0,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  expect: {
    toHaveScreenshot: {
      // Tight on purpose, and measured (docs/ci.md#visual-regression). `threshold` (0.02) is how different one pixel's
      // colour must be to count as changed; `maxDiffPixelRatio` (0.001) is the share of changed pixels allowed, about 900
      // pixels of a 1280 x 720 page: a moved icon or a 1 px border fails, a stray anti-aliased pixel does not. Same
      // machine and image rendered the pages identically in every repeat (14 runs, 0 differing pixels), so there is no
      // noise to absorb; 0.02 catches a +12 shift of a brand colour channel, where Playwright's default 0.2 and a
      // 0.1 both miss it. The ceiling asked for was 0.01 on the pixel ratio; this is ten times tighter.
      threshold: 0.02,
      maxDiffPixelRatio: 0.001,
      animations: 'disabled',
      caret: 'hide',
    },
  },
  use: {
    baseURL: `http://localhost:${PORT}/AI-CRM/`,
    // The same machine setting everywhere: dates and numbers are formatted by locale and zone.
    locale: 'en-US',
    timezoneId: 'UTC',
    reducedMotion: 'reduce',
    deviceScaleFactor: 1,
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `node e2e-demo/pages-server.mjs ${PORT}`,
    url: `http://localhost:${PORT}/AI-CRM/`,
    reuseExistingServer: false,
    timeout: 30_000,
  },
})
