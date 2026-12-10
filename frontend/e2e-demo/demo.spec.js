// @ts-check
// The GitHub Pages demo as a visitor meets it: no backend, the API in a service worker, served like Pages
// (a copy of index.html per route, 404.html for a route with a parameter). pages.yml deploys only if this passes.
import { expect, test } from '@playwright/test'

const DEAL = 'Tapti Logistics: label printers'
const DEAL_VALUE = 125000
/** "₹54,32,000" or "₹5,432,000" -> 5432000, whatever the browser's grouping. */
const amount = (text) => Number(text.replace(/[^\d]/g, ''))

test('sign in as the Sales Manager, close a deal as Won from the Pipeline, the Dashboard follows', async ({ page }) => {
  // The card has a line per currency (the seed has one USD deal); the deal closed here is INR, so read that line.
  const openPipeline = () => page.getByRole('group', { name: 'Open pipeline value' }).locator('[data-currency="INR"]')
  let before = 0

  await test.step('sign in with the demo button; the banner is on every page', async () => {
    await page.goto('login')
    await expect(page.getByRole('note', { name: 'Demo mode' })).toContainText('data stays in your browser')
    await page.getByRole('button', { name: 'Try as Sales Manager' }).click()
    await expect(page).toHaveURL(/\/AI-CRM\/?$/)
    await expect(openPipeline()).toContainText('₹')
    before = amount(await openPipeline().innerText())
  })

  await test.step('Reports: 4 deals won', async () => {
    await page.getByRole('tab', { name: 'Reports' }).click()
    await expect(page.getByRole('group', { name: 'Deals won' })).toContainText('4')
  })

  await test.step('Pipeline: move a deal to Closed Won', async () => {
    await page.getByRole('link', { name: 'Pipeline' }).click()
    await expect(page).toHaveURL(/\/AI-CRM\/deals$/)
    // The URL changes before the lazy Pipeline chunk renders; wait for the page itself.
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    await page.getByRole('button', { name: 'List' }).click() // the board is the default from md up
    await page.getByText(DEAL).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel('Stage').selectOption('won')
    await dialog.getByRole('button', { name: 'Save' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('row', { name: new RegExp(DEAL) })).toContainText('Closed Won')
  })

  await test.step('Dashboard: one more win, and the open pipeline is smaller by its value', async () => {
    await page.getByRole('link', { name: 'Dashboard' }).click()
    await expect.poll(async () => amount(await openPipeline().innerText())).toBe(before - DEAL_VALUE)
    await page.getByRole('tab', { name: 'Reports' }).click()
    await expect(page.getByRole('group', { name: 'Deals won' })).toContainText('5')
  })
})

test('the chat streams an answer from the demo records with a citation that opens the record, and refuses what it cannot find', async ({
  page,
}) => {
  await page.goto('login')
  await page.getByRole('button', { name: 'Try as Member' }).click()
  await expect(page).toHaveURL(/\/AI-CRM\/?$/)
  await page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }).click()
  const message = page.getByRole('textbox', { name: 'Message' })
  await message.fill('What is the status of Tapti Logistics?')
  await message.press('Enter')
  const reply = page.getByRole('article', { name: 'Assistant answer' }).last()
  await expect(reply).toContainText('From your records')
  const chip = reply.getByRole('link').first()
  await expect(chip).toContainText('Tapti')
  await chip.click()
  await expect(page).toHaveURL(/\/AI-CRM\/(leads\/[0-9a-f]{24}|deals|contacts|companies)(\?open=[0-9a-f]{24})?$/)
  // A lead has a page; any other record opens in its own edit dialog on its list.
  await expect(
    page
      .getByRole('dialog', { name: /^Edit (deal|contact|company)$/ })
      .or(page.getByRole('heading', { name: /Tapti/ }))
      .first(),
  ).toBeVisible()

  await page.keyboard.press('Escape') // closes the record's dialog, if the chip opened one
  await page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }).click()
  await message.fill('What is the weather forecast tomorrow?')
  await message.press('Enter')
  await expect(page.getByRole('article', { name: 'Assistant answer' }).last()).toContainText(
    'Not found in your records',
  )
})

for (const path of ['pipeline', 'deals']) {
  test(`a hard reload of /AI-CRM/${path} loads the app with status 200`, async ({ page }) => {
    // First visit straight to the deep link: Pages answers with the route's copy of index.html.
    const response = await page.goto(path)
    expect(response?.status()).toBe(200)
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    await expect(page).toHaveURL(/\/AI-CRM\/deals$/)

    // Shift+reload: the browser bypasses the service worker; MSW re-registers and the app still talks to it.
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Page.reload', { ignoreCache: true })
    await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
    await expect(page.getByRole('note', { name: 'Demo mode' })).toBeVisible()

    // And the API is answered: sign in from here and the deals load.
    await page.getByRole('link', { name: 'Log in' }).first().click()
    await page.getByRole('button', { name: 'Try as Member' }).click()
    await page.getByRole('link', { name: 'Pipeline' }).click()
    await expect(page.getByText(DEAL)).toBeVisible()
  })
}

test('a hard reload of a route with a parameter still loads the app, through 404.html', async ({ page }) => {
  // /leads/:id can't have a file of its own, so Pages answers 404 with the app (scripts/pages-routes.mjs).
  const response = await page.goto(`leads/${'0'.repeat(24)}`)
  expect(response?.status()).toBe(404)
  await expect(page.getByRole('note', { name: 'Demo mode' })).toBeVisible()
})
