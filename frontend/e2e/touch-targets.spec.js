// @ts-check
// Touch targets for what the demo can't show: the Settings rows only an owner gets (remove a member, delete team,
// delete template). A second member is planted through the e2e server's control port (backend/scripts/e2e-server.js). Real stack, a fresh org, 360 px. The rule and the exceptions: e2e-support/touch-targets.mjs.
import { expect, test } from '@playwright/test'

import { touchTargets } from '../e2e-support/touch-targets.mjs'

test.use({ viewport: { width: 360, height: 800 } })

test('an owner’s Settings rows (members, teams, templates) are at least 44 x 44 px on a phone', async ({ page }) => {
  const stamp = Date.now()
  const touch = touchTargets(page, { checkExceptionsUsed: false })

  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Touch Org ${stamp}`)
  await page.getByLabel('Your name').fill('Tess Owner')
  await page.getByLabel('Email').fill(`touch.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')

  const seeded = await page.request.post('http://127.0.0.1:5056/seed-member', {
    data: { ownerEmail: `touch.${stamp}@e2e.test`, name: 'Mira Member' },
  })
  expect(seeded.ok()).toBe(true)

  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Members & Teams' }).click()
  // The member's row: a role select and a remove button, which only an owner or admin gets.
  await expect(page.getByRole('button', { name: 'Remove Mira Member' })).toBeVisible()
  await page.getByRole('textbox', { name: 'New team name' }).fill('Closers')
  await page.getByRole('button', { name: 'Add team' }).click()
  await expect(page.getByText('Closers')).toBeVisible()
  await touch.check('settings: Members & Teams (owner)')

  await page.getByRole('tab', { name: 'Pipeline & Templates' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Intro')
  await page.getByLabel('Subject').fill('Hello')
  await page.getByLabel('Body').fill('Hi there')
  await page.getByRole('button', { name: 'Add template' }).click()
  await expect(page.getByRole('button', { name: 'Delete template Intro' })).toBeVisible()
  await touch.check('settings: Pipeline & Templates (owner)')

  touch.report()
})
