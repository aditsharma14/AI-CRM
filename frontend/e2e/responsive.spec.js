// @ts-check
// The responsive shell against the real API: no horizontal overflow on any main page at 360, 768 and 1280 px; below md
// a drawer (opens, traps focus, closes on Escape and on navigation); the icon rail at md; the full sidebar at lg.
import { expect, test } from '@playwright/test'

const PASSWORD = 'correct-horse-battery'
/** @type {[string, string][]} */
const PAGES = [
  ['Dashboard', '/'],
  ['Leads', '/leads'],
  ['Contacts', '/contacts'],
  ['Companies', '/companies'],
  ['Pipeline', '/deals'],
  ['Tasks', '/tasks'],
  ['Calendar', '/calendar'],
  ['Settings', '/settings'],
]
const WIDTHS = [360, 768, 1280]

/** @type {{ email: string, leadId: string }} */
let seeded

test.beforeAll(async ({ playwright, baseURL }) => {
  const api = await playwright.request.newContext({ baseURL })
  const email = `resp.${Date.now()}@e2e.test`
  const registered = await (
    await api.post('/api/v1/auth/register-org', {
      data: { orgName: 'Responsive Org', name: 'Rae Owner', email, password: PASSWORD },
    })
  ).json()
  const headers = { Authorization: `Bearer ${registered.data.accessToken}` }
  /** @param {string} path @param {object} data */
  const post = async (path, data) => (await (await api.post(`/api/v1${path}`, { data, headers })).json()).data
  const company = await post('/companies', {
    name: 'Acme Industrial Holdings International',
    industry: 'Manufacturing',
  })
  const lead = await post('/leads', {
    name: 'Acme renewal with a deliberately long lead name that must not widen the page',
    email: 'a-very-long-email-address@subdomain.acme-industrial.example',
    companyId: company._id,
  })
  await post('/contacts', { name: 'Jordan Rivera', email: 'jordan@acme.example', companyId: company._id })
  await post('/deals', { title: 'Acme platform rollout', value: 48000, companyId: company._id })
  await post('/activities', { type: 'task', title: 'Send proposal to Acme', priority: 'high' })
  seeded = { email, leadId: lead._id }
  await api.dispose()
})

/** @param {import('@playwright/test').Page} page */
async function signIn(page) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(seeded.email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /sign in|log in/i }).click()
  await expect(page).toHaveURL('/')
}

/** @param {import('@playwright/test').Page} page */
const overflow = (page) =>
  page.evaluate(() => ({ scroll: document.scrollingElement?.scrollWidth ?? 0, inner: window.innerWidth }))

for (const width of WIDTHS) {
  test.describe(`at ${width}px`, () => {
    test.use({ viewport: { width, height: 800 } })

    for (const [name, path] of PAGES) {
      test(`${name} has no horizontal overflow`, async ({ page }) => {
        // The calendar's month grid is made responsive with the pages (commit 5); until then it is 399px wide at 360.
        test.fixme(width === 360 && name === 'Calendar', 'month grid overflows until the Calendar page is migrated')
        await signIn(page)
        await page.goto(path)
        await page.waitForLoadState('networkidle')
        await expect(page.getByRole('status', { name: 'Loading page' })).toHaveCount(0)
        const { scroll, inner } = await overflow(page)
        expect(scroll).toBeLessThanOrEqual(inner)
      })
    }

    test('the lead page has no horizontal overflow', async ({ page }) => {
      await signIn(page)
      await page.goto(`/leads/${seeded.leadId}`)
      await page.waitForLoadState('networkidle')
      const { scroll, inner } = await overflow(page)
      expect(scroll).toBeLessThanOrEqual(inner)
    })
  })
}

test.describe('below md: the drawer', () => {
  test.use({ viewport: { width: 360, height: 800 } })

  test('opens from the menu button, traps focus, closes on Escape and returns focus', async ({ page }) => {
    await signIn(page)
    const menuButton = page.getByRole('button', { name: 'Open menu' })
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden() // the sidebar is not on a phone
    await menuButton.click()
    const drawer = page.getByRole('dialog', { name: 'Nimbus CRM' })
    await expect(drawer).toBeVisible()
    for (let i = 0; i < 14; i++) {
      await page.keyboard.press('Tab')
      expect(await page.evaluate(() => Boolean(document.activeElement?.closest('[role="dialog"]')))).toBe(true)
    }
    await page.keyboard.press('Escape')
    await expect(drawer).toBeHidden()
    await expect(menuButton).toBeFocused()
  })

  test('closes when a link is followed', async ({ page }) => {
    await signIn(page)
    await page.getByRole('button', { name: 'Open menu' }).click()
    await page.getByRole('dialog', { name: 'Nimbus CRM' }).getByRole('link', { name: 'Leads' }).click()
    await expect(page).toHaveURL('/leads')
    await expect(page.getByRole('dialog')).toBeHidden()
  })

  test('search works on a phone', async ({ page }) => {
    await signIn(page)
    await page.getByRole('button', { name: 'Search' }).click()
    await page.getByPlaceholder(/Search leads/).fill('Acme')
    await expect(page.getByRole('button', { name: /Acme renewal/ })).toBeVisible()
  })
})

test.describe('md and lg', () => {
  test('md shows the icon rail, with no menu button', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 800 })
    await signIn(page)
    await expect(page.getByRole('button', { name: 'Open menu' })).toBeHidden()
    await expect(page.locator('aside')).toHaveCSS('width', '64px')
    await expect(page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Leads' })).toBeVisible()
    await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Leads', { exact: true })).toBeHidden()
  })

  test('lg shows the full sidebar, and a collapse is remembered across a reload', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await signIn(page)
    await expect(page.locator('aside')).toHaveCSS('width', '256px')
    await expect(page.getByRole('navigation', { name: 'Main' }).getByText('Leads', { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Collapse sidebar' }).click()
    await expect(page.locator('aside')).toHaveCSS('width', '64px')
    await page.reload()
    await expect(page.locator('aside')).toHaveCSS('width', '64px')
    await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeVisible()
  })
})

test.describe('lists', () => {
  test('a phone gets cards with an actions menu; md and up get the table', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 })
    await signIn(page)
    await page.goto('/contacts')
    await expect(page.getByRole('listitem').filter({ hasText: 'Jordan Rivera' })).toBeVisible()
    await expect(page.getByRole('table')).toHaveCount(0)
    await page.getByRole('button', { name: 'Actions for Jordan Rivera' }).click()
    await expect(page.getByRole('menuitem', { name: 'Open' })).toBeVisible()
    await page.keyboard.press('Escape')

    await page.setViewportSize({ width: 1280, height: 800 })
    await expect(page.getByRole('table')).toBeVisible()
    await expect(page.getByRole('cell', { name: 'Jordan Rivera' })).toBeVisible()
  })
})
