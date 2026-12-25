// @ts-check
// The owner removes a member in Settings, sees how many records they own, picks a colleague to take them, and converts one
// of the moved leads to a deal: before ADR 0040 that conversion failed with 400 INVALID_OWNER and no screen could fix it.
import { expect, test } from '@playwright/test'

const PASSWORD = 'correct-horse-battery'

test('removing a member hands their leads to the colleague the owner picks, and a moved lead converts', async ({
  page,
  request,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Leaver Org ${stamp}`)
  await page.getByLabel('Your name').fill('Olive Owner')
  await page.getByLabel('Email').fill(`olive.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  const auth = { Authorization: `Bearer ${accessToken}` }

  /**
   * Adds a member to the owner's org through the e2e control port (email is on in this server, so an invite link is not
   * returned), then signs them in. The `request` fixture has its own cookie jar: their refresh cookie must not replace the owner's.
   * @param {string} name
   */
  async function join(name) {
    const seeded = await request.post('http://127.0.0.1:5056/seed-member', {
      data: { ownerEmail: `olive.${stamp}@e2e.test`, name },
    })
    expect(seeded.ok()).toBe(true)
    const { email } = await seeded.json()
    const login = await request.post('/api/v1/auth/login', { data: { email, password: 'password123' } })
    expect(login.ok()).toBe(true)
    return (await login.json()).data.accessToken
  }
  await join('Colleen')
  const leaverToken = await join('Leaver')
  const lead = await request.post('/api/v1/leads', {
    headers: { Authorization: `Bearer ${leaverToken}` },
    data: { name: `Orphan candidate ${stamp}` },
  })
  expect(lead.ok()).toBe(true)

  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Members & Teams' }).click()
  await page.getByRole('button', { name: 'Remove Leaver' }).click()
  const dialog = page.getByRole('dialog', { name: 'Remove this member?' })
  await expect(dialog.getByText(/They own 1 lead/)).toBeVisible()
  await dialog.getByLabel('Give their records to').selectOption({ label: 'Colleen' })
  await dialog.getByRole('button', { name: 'Remove' }).click()
  await expect(page.getByRole('button', { name: 'Remove Leaver' })).toHaveCount(0)

  // The lead now belongs to Colleen, and it converts.
  const leads = await (await page.request.get('/api/v1/leads?limit=50', { headers: auth })).json()
  const moved = leads.data.find((/** @type {{ name: string }} */ l) => l.name === `Orphan candidate ${stamp}`)
  expect(moved.ownerId).toBeTruthy()
  const members = (await (await page.request.get('/api/v1/org/members', { headers: auth })).json()).data
  expect(moved.ownerId).toBe(members.find((/** @type {{ name: string }} */ m) => m.name === 'Colleen')._id)

  await page.goto('/leads')
  // The row opens the edit dialog (its name is a link to the detail page).
  await page
    .getByRole('row', { name: new RegExp(`Orphan candidate ${stamp}`) })
    .getByRole('cell', { name: 'new' })
    .click()
  const edit = page.getByRole('dialog', { name: 'Edit lead' })
  await edit.getByRole('button', { name: 'Convert to deal' }).click()
  await expect(edit).toBeHidden()
  const deals = await (await page.request.get('/api/v1/deals?limit=50', { headers: auth })).json()
  expect(
    deals.data.some((/** @type {{ convertedFromLeadId?: string }} */ d) => d.convertedFromLeadId === moved._id),
  ).toBe(true)
})
