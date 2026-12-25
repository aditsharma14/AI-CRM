// @ts-check
// Two sessions on one deal (two browser contexts, as two people would have): both open it, one saves, the other saves
// after and gets the conflict. What the second typed stays in the form, nothing of it was saved, both versions are shown with
// labels, and "Keep my changes" says nothing is saved until Save is pressed. Then Save puts it through.
import { expect, test } from '@playwright/test'

const PASSWORD = 'correct-horse-battery'

/** @param {import('@playwright/test').Page} page @param {string} id */
async function openDeal(page, id) {
  await page.goto(`/deals?open=${id}`)
  const dialog = page.getByRole('dialog', { name: 'Edit deal' })
  await expect(dialog).toBeVisible()
  await expect(dialog.getByLabel('Title')).not.toHaveValue('')
  return dialog
}

test('a second session that saves a deal after the first gets the conflict, keeps its typed text, and loses nothing', async ({
  page,
  browser,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const email = `two.${stamp}@e2e.test`
  // Session A: registers, and creates the deal through the API.
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Two Org ${stamp}`)
  await page.getByLabel('Your name').fill('Ana Owner')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  const auth = { Authorization: `Bearer ${accessToken}` }
  const made = await page.request.post('/api/v1/deals', { headers: auth, data: { title: 'Shared deal', value: 100 } })
  expect(made.ok()).toBe(true)
  const id = (await made.json()).data._id

  // Session B: its own browser context, signed in as the same account.
  const contextB = await browser.newContext()
  const pageB = await contextB.newPage()
  try {
    await pageB.goto('/login')
    await pageB.getByLabel('Email').fill(email)
    await pageB.getByLabel('Password').fill(PASSWORD)
    await pageB.getByRole('button', { name: /sign in|log in/i }).click()
    await expect(pageB).toHaveURL('/')

    // Both open the deal.
    const dialogA = await openDeal(page, id)
    const dialogB = await openDeal(pageB, id)

    // A changes the value and saves.
    await dialogA.getByLabel('Value').fill('250')
    await dialogA.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('dialog', { name: 'Edit deal' })).toBeHidden()

    // B changed the same field and a title, and saves from the page it opened before.
    await dialogB.getByLabel('Title').fill('Renamed by B')
    await dialogB.getByLabel('Value').fill('999')
    await dialogB.getByRole('button', { name: 'Save' }).click()

    const alert = dialogB.getByRole('alert')
    await expect(alert).toContainText('Someone else changed this record while you were editing')
    await expect(alert).toContainText('Nothing was saved')
    // Both versions, with labels, not field names.
    await expect(alert.getByRole('row', { name: /Value/ })).toContainText('999')
    await expect(alert.getByRole('row', { name: /Value/ })).toContainText('250')
    await expect(alert).not.toContainText('stageKey')
    // The typed text is still in the form.
    await expect(dialogB.getByLabel('Title')).toHaveValue('Renamed by B')
    await expect(dialogB.getByLabel('Value')).toHaveValue('999')
    // And nothing of B was saved.
    const stored = (await (await page.request.get(`/api/v1/deals/${id}`, { headers: auth })).json()).data
    expect(stored).toMatchObject({ title: 'Shared deal', value: 250 })

    // Keep my changes: it says nothing is saved yet; Save then puts B's text through.
    await alert.getByRole('button', { name: /Keep my changes/ }).click()
    await expect(dialogB.getByRole('status')).toContainText('Nothing is saved until you press Save')
    await expect(dialogB.getByLabel('Title')).toHaveValue('Renamed by B')
    const still = (await (await page.request.get(`/api/v1/deals/${id}`, { headers: auth })).json()).data
    expect(still).toMatchObject({ title: 'Shared deal', value: 250 })
    await dialogB.getByRole('button', { name: 'Save' }).click()
    await expect(pageB.getByRole('dialog', { name: 'Edit deal' })).toBeHidden()
    const final = (await (await page.request.get(`/api/v1/deals/${id}`, { headers: auth })).json()).data
    expect(final).toMatchObject({ title: 'Renamed by B', value: 999 })
  } finally {
    await contextB.close()
  }
})
