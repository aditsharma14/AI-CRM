// @ts-check
// The Pages demo on a phone: the pages don't overflow, and the drawer opens and closes.
import { expect, test } from '@playwright/test'

test.use({ viewport: { width: 360, height: 800 } })

test('no horizontal overflow on the main pages at 360px, and the drawer opens and closes', async ({ page }) => {
  await page.goto('login')
  await page.getByRole('button', { name: 'Try as Sales Manager' }).click()
  await expect(page).toHaveURL(/\/AI-CRM\/?$/)
  // The calendar joins when its page is made responsive (commit 5).
  for (const route of ['', 'leads', 'contacts', 'companies', 'deals', 'tasks', 'settings']) {
    await page.goto(route)
    await page.waitForLoadState('networkidle')
    await expect(page.getByRole('status', { name: 'Loading page' })).toHaveCount(0)
    const { scroll, inner } = await page.evaluate(() => ({
      scroll: document.scrollingElement?.scrollWidth ?? 0,
      inner: window.innerWidth,
    }))
    expect(scroll, `/${route}`).toBeLessThanOrEqual(inner)
  }
  await page.getByRole('button', { name: 'Open menu' }).click()
  const drawer = page.getByRole('dialog', { name: 'Nimbus CRM' })
  await expect(drawer).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(drawer).toBeHidden()
})
