// @ts-check
// Touch targets on the demo (a manager, with data on every page): see e2e-support/touch-targets.mjs.
import { expect, test } from '@playwright/test'

import { touchTargets } from '../e2e-support/touch-targets.mjs'

test.use({ viewport: { width: 360, height: 800 } })

test('every control is at least 44 x 44 px on a phone, except the listed ones', async ({ page }) => {
  test.setTimeout(120_000)
  const touch = touchTargets(page)
  const check = touch.check

  // A reload would drop the demo's session (it lives in memory), so after signing in every page is reached the way a
  // person on a phone does it: through the drawer.
  async function go(label) {
    await page.getByRole('button', { name: 'Open menu' }).click()
    await page.getByRole('dialog', { name: 'Nimbus CRM' }).getByRole('link', { name: label, exact: true }).click()
    await expect(page.getByRole('dialog', { name: 'Nimbus CRM' })).toBeHidden()
  }

  // Signed out: the header's Log in and Sign up, and the banner's links.
  await page.goto('leads')
  await check('guest shell')

  await page.goto('login')
  await check('login', 'body')
  await page.getByRole('button', { name: 'Try as Sales Manager' }).click()
  await expect(page).toHaveURL(/\/AI-CRM\/?$/)

  for (const name of ['Dashboard', 'Leads', 'Contacts', 'Companies', 'Pipeline', 'Tasks', 'Calendar', 'Chat']) {
    await go(name)
    await check(name.toLowerCase())
  }

  // The chat with an answer on screen (copy, thumbs, citation chips, the composer) and its conversations drawer.
  await page.getByRole('textbox', { name: 'Message' }).fill('What is the status of Tapti Logistics?')
  await page.getByRole('textbox', { name: 'Message' }).press('Enter')
  await expect(page.getByRole('button', { name: 'Good answer' })).toBeVisible()
  await check('chat with an answer')
  await page.getByRole('button', { name: 'Conversations' }).click()
  await check('chat conversations', '[role=dialog]')
  await page.keyboard.press('Escape')

  // The shell: the drawer, the search palette and the account menu.
  await go('Leads')
  await page.getByRole('button', { name: 'Open menu' }).click()
  await check('drawer', '[role=dialog]')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Search' }).click()
  await page.getByRole('dialog', { name: 'Search' }).waitFor() // the palette is a lazy chunk
  await check('search palette', '[role=dialog][aria-label=Search]')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Account menu' }).click()
  await check('account menu', '[role=menu]')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /^Notifications/ }).click()
  await check('notifications', '[data-radix-popper-content-wrapper]')
  await page.keyboard.press('Escape')

  // A list row's actions menu (the card's), then each page's "New ..." dialog.
  await page
    .getByRole('button', { name: /^Actions for / })
    .first()
    .click()
  await check('row actions menu', '[role=menu]')
  await page.keyboard.press('Escape')
  for (const [name, button] of [
    ['Leads', 'New lead'],
    ['Contacts', 'New contact'],
    ['Companies', 'New company'],
    ['Pipeline', 'New deal'],
    ['Tasks', 'New task'],
  ]) {
    await go(name)
    await page.getByRole('button', { name: button }).click()
    await check(`${button} dialog`, '[role=dialog]')
    await page.keyboard.press('Escape')
  }

  // A lead opened from its row (notes, brief).
  await go('Leads')
  await page
    .getByRole('button', { name: /^Actions for / })
    .first()
    .click()
  await page.getByRole('menuitem').first().click()
  await check('lead', 'body')

  // Settings: every tab, with its rows' icon buttons.
  await go('Settings')
  for (const tab of ['Profile', 'Organization', 'Members & Teams', 'Pipeline & Templates']) {
    await page.getByRole('tab', { name: tab }).click()
    await check(`settings: ${tab}`)
  }

  touch.report()
})
