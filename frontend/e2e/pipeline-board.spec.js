// @ts-check
// The Kanban board on the real stack: a pointer drag, a keyboard drag (including into a closing column), and a move the
// server refuses with 409 (someone else moved the deal first): the card goes back, the toast says why, the board shows
// the server's truth. Desktop width: below md the page is the list (covered by the responsive specs).
import { expect, test } from '@playwright/test'

/**
 * Registers a fresh org, creates deals in its first stage through the API, and opens the board.
 * @param {import('@playwright/test').Page} page
 * @param {[string, number][]} deals
 */
async function openBoard(page, deals) {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Board Org ${stamp}`)
  await page.getByLabel('Your name').fill('Bea Owner')
  await page.getByLabel('Email').fill(`board.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill('correct-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')

  // The refresh cookie is the browser's, shared with page.request: this is the signed-in owner's own access token.
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  const auth = { Authorization: `Bearer ${accessToken}` }
  /** @type {Record<string, string>} */
  const created = {}
  for (const [title, value] of deals) {
    const res = await page.request.post('/api/v1/deals', { headers: auth, data: { title, value } })
    expect(res.ok()).toBe(true)
    created[title] = (await res.json()).data._id
  }
  await page.goto('/deals')
  await expect(page.getByRole('heading', { name: 'Pipeline' })).toBeVisible()
  /** @param {string} label */
  const column = (label) => page.getByRole('region', { name: new RegExp(`^${label}, \\d+ deals?$`) })
  await expect(column('New')).toBeVisible()
  return { auth, created, column }
}

/**
 * Presses on the card and moves to the middle of the column in small steps, as a hand does (dnd-kit needs movement).
 * @param {import('@playwright/test').Page} page
 * @param {import('@playwright/test').Locator} card
 * @param {import('@playwright/test').Locator} column
 */
async function drag(page, card, column) {
  const from = await card.boundingBox()
  const to = await column.boundingBox()
  if (!from || !to) throw new Error('drag: card or column is not on screen')
  await page.mouse.move(from.x + from.width / 2, from.y + 12)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2 + 12, from.y + 24, { steps: 4 })
  await page.mouse.move(to.x + to.width / 2, to.y + 120, { steps: 20 })
  await page.mouse.up()
}

test('dragging a card to another stage moves it, its count and its totals, with an Idempotency-Key, and survives a reload', async ({
  page,
}) => {
  const { column } = await openBoard(page, [
    ['Alpha', 100],
    ['Beta', 200],
  ])
  await expect(column('New')).toContainText('$300')

  const sent = page.waitForRequest((req) => req.url().includes('/move-stage') && req.method() === 'PATCH')
  await drag(page, page.getByLabel(/^Alpha, /), column('Qualified'))

  await expect(column('Qualified')).toContainText('Alpha')
  await expect(column('Qualified')).toContainText('$100')
  await expect(column('New')).toContainText('$200')
  await expect(column('New')).not.toContainText('Alpha')
  expect((await sent).headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/)

  await page.reload()
  await expect(column('Qualified')).toContainText('Alpha')
  await expect(column('New')).toContainText('Beta')
})

test('keyboard: space lifts, arrow keys choose the stage, space drops; a closing column accepts the drop and closes the deal', async ({
  page,
}) => {
  const { column } = await openBoard(page, [['Gamma', 500]])
  const handle = page.getByLabel(/^Gamma, /)
  await handle.focus()
  await page.keyboard.press('Space')
  await expect(page.getByText(/Picked up Gamma|Gamma is over New/)).toBeAttached() // announced to screen readers
  // One stage per arrow press; wait for each announcement, since the board re-measures between presses.
  for (const stage of ['Qualified', 'Proposal', 'Negotiation', 'Closed Won']) {
    await page.keyboard.press('ArrowRight')
    await expect(page.getByText(new RegExp(`Gamma is over ${stage}`))).toBeAttached()
  }
  await page.keyboard.press('Space')

  await expect(page.getByText(/Dropped Gamma in Closed Won/)).toBeAttached()
  await expect(column('Closed Won')).toContainText('Gamma')
  await expect(column('Closed Won')).toContainText('won') // the card's status badge: the move closed the deal
  await expect(column('Closed Won')).toContainText('$500')
  await expect(page.getByRole('region', { name: 'New, 0 deals' })).toBeVisible()
})

test('keyboard: arrow presses that arrive together are all counted', async ({ page }) => {
  const { column } = await openBoard(page, [['Gamma', 500]])
  await page.getByLabel(/^Gamma, /).focus()
  await page.keyboard.press('Space')
  await expect(page.getByText(/Picked up Gamma|Gamma is over New/)).toBeAttached()
  // Key presses that reach the page together (a busy main thread queues them, then runs them back to back) before the
  // board has re-rendered from the last one. Real key events cannot be made to arrive that close from outside the page,
  // so the burst is dispatched inside one task. Each press must still move one stage.
  await page.evaluate(() => {
    for (let i = 0; i < 4; i++)
      document.activeElement?.dispatchEvent(
        new KeyboardEvent('keydown', { code: 'ArrowRight', key: 'ArrowRight', bubbles: true }),
      )
  })
  await expect(page.getByText(/Gamma is over Closed Won/)).toBeAttached()
  await page.keyboard.press('Space')
  await expect(page.getByText(/Dropped Gamma in Closed Won/)).toBeAttached()
  await expect(column('Closed Won')).toContainText('Gamma')
})

test('a deal made while the stages are still loading goes into the first stage', async ({ page }) => {
  await openBoard(page, [['Seed', 1]])
  // A slow answer for the pipeline stages, and a fresh page load so nothing is cached: the dialog opens before they arrive.
  await page.route('**/api/v1/org/pipeline-stages', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 1500)) // the network's delay, not a wait for the page
    await route.continue()
  })
  await page.goto('/deals')
  await page
    .getByRole('button', { name: /new deal|create your first deal/i })
    .first()
    .click()
  const dialog = page.getByRole('dialog', { name: 'New deal' })
  await dialog.getByLabel('Title').fill('Early bird')
  await expect(dialog.getByLabel('Stage').getByRole('option').first()).toBeAttached() // the stages have arrived
  await dialog.getByRole('button', { name: 'Create' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('region', { name: /^New, 2 deals$/ })).toContainText('Early bird')
})

test('keyboard: escape cancels and the card stays', async ({ page }) => {
  const { column } = await openBoard(page, [['Delta', 40]])
  await page.getByLabel(/^Delta, /).focus()
  await page.keyboard.press('Space')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('Escape')
  await expect(page.getByText(/Cancelled\. Delta stays where it was/)).toBeAttached()
  await expect(column('New')).toContainText('Delta')
})

test('409: the move is refused because someone else moved the deal first: the card goes back, a toast says why, the board shows where the deal really is', async ({
  page,
}) => {
  const { auth, created, column } = await openBoard(page, [
    ['Epsilon', 100],
    ['Zeta', 200],
  ])
  // The other person's move happens on the server; ours is answered with the 409 the API gives a lost race.
  let refused = false
  await page.route('**/api/v1/deals/*/move-stage', async (route) => {
    if (refused) return route.continue()
    refused = true
    const theirs = await page.request.patch(`/api/v1/deals/${created.Epsilon}/move-stage`, {
      headers: auth,
      data: { stageKey: 'lost' },
    })
    expect(theirs.ok()).toBe(true)
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        success: false,
        data: null,
        error: { code: 'CONFLICT', message: 'This deal was moved by someone else. Reload it and try again.' },
        meta: null,
      }),
    })
  })

  await drag(page, page.getByLabel(/^Epsilon, /), column('Qualified'))

  // First: Radix's toast viewport repeats the text in a live region a moment after the toast itself shows.
  await expect(page.getByText(/This deal was moved by someone else/).first()).toBeVisible()
  await expect(column('Qualified')).not.toContainText('Epsilon') // rolled back, not left where we dropped it
  await expect(column('Closed Lost')).toContainText('Epsilon') // the refetch: where the other person put it
  await expect(column('New')).toContainText('$200') // and the totals follow
  await expect(column('New')).not.toContainText('Epsilon')
})
