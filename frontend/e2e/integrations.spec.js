// @ts-check
// Settings → Import / Export and Integrations end to end: a CSV import (preview with a per-row error, then the real
// import by the worker) lands in the leads list; a webhook URL pointing at a private address is refused at save with
// a field error. Real UI, real API, real worker.
import { expect, test } from '@playwright/test'

test('a CSV import creates the leads, and a private webhook URL is refused at save', async ({ page }) => {
  const stamp = Date.now()
  const ada = `Ada Import ${stamp}`
  const csv = `Name,Email\n${ada},ada.${stamp}@import.test\n,nameless.${stamp}@import.test\n`

  await test.step('register', async () => {
    await page.goto('/register')
    await page.getByLabel('Organization name').fill(`Import Org ${stamp}`)
    await page.getByLabel('Your name').fill('Erin Owner')
    await page.getByLabel('Email').fill(`imp.${stamp}@e2e.test`)
    await page.getByLabel('Password').fill('correct-horse-battery')
    await page.getByRole('button', { name: /create/i }).click()
    await expect(page).toHaveURL('/')
  })

  await test.step('preview shows the row without a name as an error, then import', async () => {
    await page.goto('/settings')
    await page.getByRole('tab', { name: 'Import / Export' }).click()
    await page
      .getByLabel('CSV file')
      .setInputFiles({ name: 'leads.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await page.getByLabel('Name', { exact: true }).selectOption('Name')
    await page.getByRole('button', { name: 'Preview' }).click()
    await expect(page.getByText('1 ready')).toBeVisible()
    await expect(page.getByText('1 with errors')).toBeVisible()
    await page.getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page.getByText(/Import finished: 1 created/)).toBeVisible({ timeout: 30_000 })
  })

  await test.step('the lead is in the list', async () => {
    await page.getByRole('navigation').first().getByRole('link', { name: 'Leads' }).click()
    await expect(page.getByRole('link', { name: ada })).toBeVisible()
  })

  await test.step('a webhook to a private address is refused with a field error', async () => {
    await page.goto('/settings')
    await page.getByRole('tab', { name: 'Integrations' }).click()
    await page.getByLabel('Endpoint URL').fill('http://127.0.0.1/hook')
    await page.getByLabel('All events').check()
    await page.getByRole('button', { name: 'Add endpoint' }).click()
    await expect(page.getByText(/not allowed|private|internal|https/i).first()).toBeVisible()
    await expect(page.getByText('will not be shown again')).toBeHidden()
  })
})
