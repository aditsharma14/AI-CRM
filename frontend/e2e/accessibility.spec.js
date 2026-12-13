// @ts-check
// Accessibility on the real stack. (1) An axe scan (WCAG 2.0/2.1 A and AA) of every main page, signed in with data on it:
// zero serious or critical violations, and the lesser ones are listed in the test's output, not hidden. (2) A path done with
// the KEYBOARD ONLY, no click and no fill: sign in, open a lead, move a deal on the board, ask the chat to add a note and
// confirm the proposed change.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const stamp = Date.now()
const password = 'correct-horse-battery'

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} label
 */
async function register(page, label) {
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`A11y ${label} ${stamp}`)
  await page.getByLabel('Your name').fill('Ada Owner')
  await page.getByLabel('Email').fill(`a11y.${label}.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  return { Authorization: `Bearer ${accessToken}` }
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} where
 * @returns {Promise<{ blocking: string[], minor: string[] }>}
 */
async function scan(page, where) {
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  const line = (/** @type {import('axe-core').Result} */ v) =>
    `${where}: ${v.id} (${v.impact}): ${v.nodes.map((n) => `${n.target.join(' ')} ${n.html.slice(0, 120)}`).join(' | ')}`
  return {
    blocking: violations.filter((v) => v.impact === 'serious' || v.impact === 'critical').map(line),
    minor: violations.filter((v) => v.impact !== 'serious' && v.impact !== 'critical').map(line),
  }
}

test('no page has a serious or critical accessibility violation', async ({ page }, info) => {
  const auth = await register(page, 'scan')
  const post = async (/** @type {string} */ path, /** @type {object} */ data) => {
    const res = await page.request.post(`/api/v1${path}`, { headers: auth, data })
    expect(res.ok(), path).toBe(true)
    return (await res.json()).data
  }
  const company = await post('/companies', { name: 'Acme Corp' })
  await post('/contacts', { name: 'Ben Contact', email: 'ben@acme.test', companyId: company._id })
  const lead = await post('/leads', { name: 'Meera Kulkarni', source: 'referral', companyId: company._id })
  await post('/deals', { title: 'Printer rollout', value: 12000 })
  await post('/notes', { entityType: 'lead', entityId: lead._id, body: 'Asked for a quote.' })

  /** @type {string[]} */
  const blocking = []
  /** @type {string[]} */
  const minor = []
  const visit = async (/** @type {string} */ path, /** @type {RegExp | string} */ ready) => {
    await page.goto(path)
    await expect(page.getByRole('heading', { name: ready }).first()).toBeVisible()
    await page.waitForLoadState('networkidle')
    const found = await scan(page, path)
    blocking.push(...found.blocking)
    minor.push(...found.minor)
  }
  await visit('/', /dashboard|welcome|good/i)
  await visit('/leads', 'Leads')
  await visit(`/leads/${lead._id}`, /Meera Kulkarni/)
  await visit('/contacts', 'Contacts')
  await visit('/companies', 'Companies')
  await visit('/deals', 'Pipeline')
  await visit('/tasks', 'Tasks')
  await visit('/calendar', 'Calendar')
  await visit('/chat', 'Chat')
  await visit('/settings', /settings/i)

  info.annotations.push({ type: 'minor/moderate findings', description: minor.join('\n') || 'none' })
  expect(blocking, 'serious or critical axe violations').toEqual([])
})

test('the sign-in and register pages have no serious or critical violation either', async ({ page }) => {
  const found = []
  for (const path of ['/login', '/register', '/forgot-password']) {
    await page.goto(path)
    await page.waitForLoadState('networkidle')
    found.push(...(await scan(page, path)).blocking)
  }
  expect(found).toEqual([])
})

/**
 * Presses Tab until the element has focus (a person's way to reach it); fails if it is not reachable in 80 presses.
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} target
 */
async function tabTo(page, target) {
  for (let i = 0; i < 80; i++) {
    const focused = await target.evaluate((el) => el === document.activeElement).catch(() => false)
    if (focused) return
    await page.keyboard.press('Tab')
  }
  throw new Error(`not reachable with Tab: ${target}`)
}

test('keyboard only: sign in, open a lead, move a deal, ask the chat for a note and confirm it', async ({ page }) => {
  // Setup with the mouse and the API is fine: the claim is about the path below. Then sign out by clearing the session.
  const auth = await register(page, 'keys')
  const post = async (/** @type {string} */ path, /** @type {object} */ data) => {
    const res = await page.request.post(`/api/v1${path}`, { headers: auth, data })
    expect(res.ok(), path).toBe(true)
    return (await res.json()).data
  }
  const leadName = `Keyboard Lead ${stamp}`
  const lead = await post('/leads', { name: leadName })
  await post('/deals', { title: 'Keyboard Deal', value: 700 })
  await page.request.post('/api/v1/auth/logout')
  await page.context().clearCookies()

  await test.step('sign in with Tab and Enter', async () => {
    await page.goto('/login')
    await tabTo(page, page.getByLabel('Email'))
    await page.keyboard.type(`a11y.keys.${stamp}@e2e.test`)
    await page.keyboard.press('Tab')
    await page.keyboard.type(password)
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL('/')
  })

  await test.step('open the lead from the leads list', async () => {
    await tabTo(page, page.getByRole('navigation').first().getByRole('link', { name: 'Leads' }))
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Leads' })).toBeVisible()
    await tabTo(page, page.getByRole('link', { name: leadName }))
    await page.keyboard.press('Enter')
    await expect(page).toHaveURL(`/leads/${lead._id}`)
    await expect(page.getByRole('heading', { name: leadName })).toBeVisible()
  })

  await test.step('move a deal to the next stage on the board', async () => {
    await tabTo(page, page.getByRole('navigation').first().getByRole('link', { name: 'Pipeline' }))
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'New, 1 deal' })).toBeVisible()
    await tabTo(page, page.getByLabel(/^Keyboard Deal, /))
    await page.keyboard.press('Space')
    await expect(page.getByText(/Picked up Keyboard Deal|Keyboard Deal is over New/)).toBeAttached()
    await page.keyboard.press('ArrowRight')
    await expect(page.getByText(/Keyboard Deal is over Qualified/)).toBeAttached()
    await page.keyboard.press('Space')
    await expect(page.getByRole('region', { name: 'Qualified, 1 deal' })).toContainText('Keyboard Deal')
  })

  await test.step('ask the chat to add a note, then confirm the proposal', async () => {
    await tabTo(page, page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }))
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible()
    await tabTo(page, page.getByRole('textbox', { name: 'Message' }))
    await page.keyboard.type(`Add a note on lead ${leadName}: called and sent the quote`)
    await page.keyboard.press('Enter')
    const confirm = page.getByRole('button', { name: 'Confirm' })
    await expect(confirm).toBeVisible({ timeout: 45_000 })
    await tabTo(page, confirm)
    await page.keyboard.press('Enter')
    await expect(page.getByText('Done', { exact: true })).toBeVisible()
    // The note exists, written by the confirmed action.
    const notes = await page.request.get(`/api/v1/notes?entityType=lead&entityId=${lead._id}`, {
      headers: {
        Authorization: `Bearer ${(await (await page.request.post('/api/v1/auth/refresh')).json()).data.accessToken}`,
      },
    })
    expect(JSON.stringify((await notes.json()).data)).toContain('called and sent the quote')
  })
})
