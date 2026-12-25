// @ts-check
// The record forms in a real browser (plan 80, D16 to D18): a cleared phone stays cleared after a reload, a manager gives a lead
// to a colleague with the keyboard and the colleague sees it, and a deal is created with a company searched on the server.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

import { touchTargets } from '../e2e-support/touch-targets.mjs'

const PASSWORD = 'correct-horse-battery'

/** @param {import('@playwright/test').Page} page @param {number} stamp */
async function register(page, stamp) {
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Forms Org ${stamp}`)
  await page.getByLabel('Your name').fill('Fay Owner')
  await page.getByLabel('Email').fill(`forms.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  return { Authorization: `Bearer ${accessToken}` }
}

test('a cleared phone number is still cleared after a reload', async ({ page }) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const auth = await register(page, stamp)
  const made = await page.request.post('/api/v1/leads', {
    headers: auth,
    data: { name: `Phone lead ${stamp}`, phone: '555 0100 99', source: 'Web' },
  })
  expect(made.ok()).toBe(true)
  const id = (await made.json()).data._id

  await page.goto('/leads')
  await page
    .getByRole('row', { name: new RegExp(`Phone lead ${stamp}`) })
    .getByRole('cell', { name: 'new' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Edit lead' })
  await expect(dialog.getByLabel('Phone')).toHaveValue('555 0100 99')
  await dialog.getByLabel('Phone').fill('')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()

  await page.reload()
  const stored = (await (await page.request.get(`/api/v1/leads/${id}`, { headers: auth })).json()).data
  expect(stored).not.toHaveProperty('phone')
  expect(stored.source).toBe('Web')
  await page
    .getByRole('row', { name: new RegExp(`Phone lead ${stamp}`) })
    .getByRole('cell', { name: 'new' })
    .click()
  await expect(page.getByRole('dialog', { name: 'Edit lead' }).getByLabel('Phone')).toHaveValue('')
})

test('a manager gives a lead to a colleague with the keyboard, and the colleague sees it as theirs', async ({
  page,
  browser,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const auth = await register(page, stamp)
  const seeded = await page.request.post('http://127.0.0.1:5056/seed-member', {
    data: { ownerEmail: `forms.${stamp}@e2e.test`, name: 'Colleen' },
  })
  expect(seeded.ok()).toBe(true)
  const { email: colleagueEmail } = await seeded.json()
  const made = await page.request.post('/api/v1/leads', { headers: auth, data: { name: `Handover ${stamp}` } })
  expect(made.ok()).toBe(true)

  await page.goto('/leads')
  await page
    .getByRole('row', { name: new RegExp(`Handover ${stamp}`) })
    .getByRole('cell', { name: 'new' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Edit lead' })
  const owner = dialog.getByRole('combobox', { name: 'Owner' })
  await expect(owner).toHaveValue('Fay Owner')
  await owner.focus()
  await owner.fill('Coll')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  await expect(owner).toHaveValue('Colleen')
  await dialog.getByRole('button', { name: 'Save' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('row', { name: new RegExp(`Handover ${stamp}`) })).toContainText('Colleen')

  const contextB = await browser.newContext()
  const pageB = await contextB.newPage()
  try {
    await pageB.goto('/login')
    await pageB.getByLabel('Email').fill(colleagueEmail)
    await pageB.getByLabel('Password').fill('password123')
    await pageB.getByRole('button', { name: /sign in|log in/i }).click()
    await expect(pageB).toHaveURL('/')
    await pageB.goto('/leads')
    const row = pageB.getByRole('row', { name: new RegExp(`Handover ${stamp}`) })
    await expect(row).toContainText('Colleen')
    await row.getByRole('cell', { name: 'new' }).click()
    const edit = pageB.getByRole('dialog', { name: 'Edit lead' })
    // Their own record: editable, and the owner is a name, not a picker.
    await expect(edit.getByLabel('Name')).toBeEnabled()
    await expect(edit.getByRole('combobox', { name: 'Owner' })).toHaveCount(0)
    await expect(edit.getByText('Colleen')).toBeVisible()
  } finally {
    await contextB.close()
  }
})

test('a deal is created with a company found by searching, and the picker is touch-sized on a phone', async ({
  page,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const auth = await register(page, stamp)
  // More companies than one page shows: the target is past the first 20 by name.
  for (let i = 0; i < 25; i++)
    await page.request.post('/api/v1/companies', {
      headers: auth,
      data: { name: `Co ${String(i).padStart(2, '0')} ${stamp}` },
    })
  const target = await page.request.post('/api/v1/companies', {
    headers: auth,
    data: { name: `Zeta Holdings ${stamp}` },
  })
  expect(target.ok()).toBe(true)

  await page.setViewportSize({ width: 360, height: 800 })
  const touch = touchTargets(page, { checkExceptionsUsed: false })
  await page.goto('/deals')
  await page
    .getByRole('button', { name: /new deal|create your first deal/i })
    .first()
    .click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Title').fill(`Deal ${stamp}`)
  await dialog.getByLabel('Currency').selectOption('USD')
  const company = dialog.getByRole('combobox', { name: 'Company' })
  await company.fill('Zeta')
  await page.getByRole('option', { name: `Zeta Holdings ${stamp}` }).click()
  await expect(company).toHaveValue(`Zeta Holdings ${stamp}`)
  await touch.check('deal dialog with pickers')
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()

  const deals = (await (await page.request.get('/api/v1/deals?limit=50', { headers: auth })).json()).data
  const deal = deals.find((/** @type {{ title: string }} */ d) => d.title === `Deal ${stamp}`)
  expect(deal.currency).toBe('USD')
  expect(deal.companyId.name).toBe(`Zeta Holdings ${stamp}`)
})

test('the lead dialog with its owner and company pickers has no serious or critical accessibility violations, open or closed', async ({
  page,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const auth = await register(page, stamp)
  await page.request.post('/api/v1/leads', { headers: auth, data: { name: `Axe lead ${stamp}` } })
  await page.goto('/leads')
  await page
    .getByRole('row', { name: new RegExp(`Axe lead ${stamp}`) })
    .getByRole('cell', { name: 'new' })
    .click()
  const dialog = page.getByRole('dialog', { name: 'Edit lead' })
  const scan = async () =>
    (await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()).violations.filter(
      (v) => v.impact === 'serious' || v.impact === 'critical',
    )
  expect(await scan()).toEqual([])
  await dialog.getByRole('combobox', { name: 'Owner' }).click()
  await expect(page.getByRole('listbox')).toBeVisible()
  expect(await scan()).toEqual([])
})
