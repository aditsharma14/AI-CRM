// @ts-check
// Visual regression: nine pages of the demo at 360, 768 and 1280 px, light and dark, plus the phone's drawer.
// Screenshots are viewport-sized; only the dashboard and a lead's page are full-page (they are the ones that scroll
// and matter below the fold). Config, thresholds and how baselines are made: playwright.visual.config.js.
import { expect, test } from '@playwright/test'

// The demo's seed dates are relative to "now" (src/demo/seed.js createSeed). Freezing the clock makes every date, the
// calendar month and "3 days ago" the same on every run.
const FROZEN_NOW = new Date('2026-06-15T10:00:00Z')

const WIDTHS = [
  { width: 360, height: 800 },
  { width: 768, height: 900 },
  { width: 1280, height: 800 },
]

/** The pages, in the order they are visited. `full`: a full-page screenshot rather than the viewport. `ready`: the name of a region that must show first (from md up). */
const PAGES = [
  { slug: 'dashboard', link: 'Dashboard', full: true },
  { slug: 'leads', link: 'Leads' },
  { slug: 'contacts', link: 'Contacts' },
  { slug: 'companies', link: 'Companies' },
  { slug: 'pipeline', link: 'Pipeline', ready: /^New, \d+ deals?$/ },
  { slug: 'tasks', link: 'Tasks' },
  { slug: 'calendar', link: 'Calendar' },
  { slug: 'chat', link: 'Chat' },
  { slug: 'settings', link: 'Settings' },
]

test.skip(
  process.platform !== 'linux' && !process.env.VISUAL_ANY_PLATFORM,
  'Baselines are Linux-only (fonts differ per OS). Run in the Playwright container: docs/ci.md#visual-regression.',
)

for (const { width, height } of WIDTHS) {
  for (const theme of ['light', 'dark']) {
    test(`${width}px ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width, height })
      await page.clock.setFixedTime(FROZEN_NOW)
      await page.addInitScript((value) => localStorage.setItem('theme', value), theme)

      /**
       * Wait until the page has settled, then compare. `expect.soft`: one changed page doesn't hide the others.
       * Settled: the network is quiet, no spinner is left (a page's own: the lead's notes, its brief), the fonts are
       * in, and two frames have been painted.
       */
      async function shot(name, options = {}) {
        await page.waitForLoadState('networkidle')
        await expect(page.getByRole('status', { name: /^Loading/ })).toHaveCount(0)
        await page.evaluate(() =>
          document.fonts.ready.then(
            () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
          ),
        )
        await expect.soft(page).toHaveScreenshot(`${name}-${width}-${theme}.png`, options)
      }

      /** Through the navigation, as a person does: a reload would drop the demo's in-memory session. */
      async function go(link) {
        // By width, not by what is visible right now: just after sign-in the shell may not have rendered yet. The
        // drawer replaces the rail below md (768).
        if (width < 768) {
          await page.getByRole('button', { name: 'Open menu' }).click()
          await page.getByRole('dialog', { name: 'Nimbus CRM' }).getByRole('link', { name: link, exact: true }).click()
          await expect(page.getByRole('dialog', { name: 'Nimbus CRM' })).toBeHidden()
        } else {
          await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: link, exact: true }).click()
        }
      }

      await page.goto('login')
      await page.getByRole('button', { name: 'Try as Sales Manager' }).click()
      await expect(page).toHaveURL(/\/AI-CRM\/?$/)

      for (const { slug, link, full, ready } of PAGES) {
        await go(link)
        // The board is lazy: the "no spinner" check alone can pass before it has mounted its loading state.
        if (ready && width >= 768) await expect(page.getByRole('region', { name: ready })).toBeVisible()
        await shot(slug, { fullPage: Boolean(full) })
      }

      // A lead's own page: the first lead's name links to it.
      await go('Leads')
      await page.locator('main a[href*="/leads/"]').first().click()
      await expect(page).toHaveURL(/\/leads\/[^/]+$/)
      await shot('lead-detail', { fullPage: true })

      // The phone's navigation drawer.
      if (width === 360) {
        await page.getByRole('button', { name: 'Open menu' }).click()
        await expect(page.getByRole('dialog', { name: 'Nimbus CRM' })).toBeVisible()
        await shot('drawer')
      }
    })
  }
}
