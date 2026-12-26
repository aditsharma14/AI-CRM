// @ts-check
// Whole-day journeys through the real stack (plan 80, stage 5, T1). Where an earlier test already walks a journey it is named
// here and not repeated: the owner removes a member and the work carries on (member-removal.spec.js), two people edit one
// record and the second is told (two-sessions.spec.js), a manager gives a lead to a colleague who sees it as theirs
// (forms.spec.js).
import { expect, test } from '@playwright/test'

const PASSWORD = 'correct-horse-battery'

// A dialog that stays open after Save has an error in it; when a journey fails, print every alert on the page so the log says why
// (one run in 29 once ended on a dialog that did not close, and its log was not kept).
test.afterEach(async ({ page }, testInfo) => {
  if (testInfo.status === testInfo.expectedStatus) return
  const alerts = await page
    .getByRole('alert')
    .allTextContents()
    .catch(() => [])
  console.log(`[${testInfo.title}] alerts on the page: ${JSON.stringify(alerts)}`)
})
const CONTROL = 'http://127.0.0.1:5056'

/** @param {import('@playwright/test').Page} page @param {string} label @param {number} stamp */
async function register(page, label, stamp) {
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`${label} Org ${stamp}`)
  await page.getByLabel('Your name').fill('Olive Owner')
  await page.getByLabel('Email').fill(`${label}.${stamp}@e2e.test`)
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  const { accessToken } = (await (await page.request.post('/api/v1/auth/refresh')).json()).data
  return { email: `${label}.${stamp}@e2e.test`, auth: { Authorization: `Bearer ${accessToken}` } }
}

/** @param {import('@playwright/test').Page} page @param {string} email @param {string} password */
async function signIn(page, email, password) {
  await page.goto('/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: /sign in|log in/i }).click()
  await expect(page).toHaveURL('/')
}

test('the owner invites a member, who accepts, signs in and sees only what a member may do', async ({
  page,
  browser,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const owner = await register(page, 'invite', stamp)
  const memberEmail = `newbie.${stamp}@e2e.test`

  await page.goto('/settings')
  await page.getByRole('tab', { name: 'Members & Teams' }).click()
  await page.getByLabel('Invite by email').fill(memberEmail)
  await page.getByRole('button', { name: 'Invite' }).click()
  await expect(page.getByText(memberEmail)).toBeVisible()

  // The mail carries the real link; no spec reads a mailbox, so the control port issues a known token for the same invite.
  const issued = await page.request.post(`${CONTROL}/issue-invite`, {
    data: { ownerEmail: owner.email, email: memberEmail },
  })
  expect(issued.ok()).toBe(true)
  const { token } = await issued.json()

  const context = await browser.newContext()
  const member = await context.newPage()
  try {
    await member.goto(`/invite/${token}`)
    await member.getByLabel('Your name').fill('Nina Newbie')
    await member.getByLabel('Choose a password').fill(PASSWORD)
    await member.getByRole('button', { name: 'Accept invite' }).click()
    await expect(member).toHaveURL('/')

    // Signed out and back in with the password they chose.
    await member.request.post('/api/v1/auth/logout')
    await signIn(member, memberEmail, PASSWORD)

    // What a member sees: the CRM, not the controls of the owner.
    await member.goto('/settings')
    await expect(member.getByRole('tab', { name: 'Integrations' })).toHaveCount(0)
    await member.getByRole('tab', { name: 'Members & Teams' }).click()
    await expect(member.getByLabel('Invite by email')).toHaveCount(0)
    const { accessToken } = (await (await member.request.post('/api/v1/auth/refresh')).json()).data
    const lead = await member.request.post('/api/v1/leads', {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { name: `Member lead ${stamp}` },
    })
    expect(lead.ok()).toBe(true)
    await member.goto('/leads')
    await member
      .getByRole('row', { name: new RegExp(`Member lead ${stamp}`) })
      .getByRole('cell', { name: 'new', exact: true })
      .click()
    const dialog = member.getByRole('dialog', { name: 'Edit lead' })
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Delete' })).toHaveCount(0)
    // The API says the same as the screen.
    const members = await member.request.get('/api/v1/org/invites', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    expect(members.status()).toBe(403)
  } finally {
    await context.close()
  }
})

test('a manager gives a lead to a member, who works it and converts it', async ({ page, browser }) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const owner = await register(page, 'convert', stamp)
  const seed = async (/** @type {string} */ name, /** @type {string} */ role) => {
    const res = await page.request.post(`${CONTROL}/seed-member`, { data: { ownerEmail: owner.email, name, role } })
    expect(res.ok()).toBe(true)
    return (await res.json()).email
  }
  const managerEmail = await seed('Manny Manager', 'manager')
  const memberEmail = await seed('Mia Member', 'member')

  const managerCtx = await browser.newContext()
  const manager = await managerCtx.newPage()
  const memberCtx = await browser.newContext()
  const member = await memberCtx.newPage()
  try {
    await signIn(manager, managerEmail, 'password123')
    await manager.goto('/leads')
    await manager.getByRole('button', { name: 'New lead' }).click()
    const create = manager.getByRole('dialog', { name: 'New lead' })
    await create.getByLabel('Name').fill(`Journey lead ${stamp}`)
    await create.getByRole('button', { name: 'Create' }).click()
    await expect(create).toBeHidden()
    await manager
      .getByRole('row', { name: new RegExp(`Journey lead ${stamp}`) })
      .getByRole('cell', { name: 'new', exact: true })
      .click()
    const edit = manager.getByRole('dialog', { name: 'Edit lead' })
    await edit.getByRole('combobox', { name: 'Owner' }).fill('Mia')
    await manager.getByRole('option', { name: 'Mia Member' }).click()
    await edit.getByRole('button', { name: 'Save' }).click()
    await expect(edit).toBeHidden()

    // The member finds it as theirs, works it (a note, a status) and converts it.
    await signIn(member, memberEmail, 'password123')
    await member.goto('/leads')
    const row = member.getByRole('row', { name: new RegExp(`Journey lead ${stamp}`) })
    await expect(row).toContainText('Mia Member')
    await row.getByRole('cell', { name: 'new', exact: true }).click()
    const mine = member.getByRole('dialog', { name: 'Edit lead' })
    await mine.getByLabel('New note').fill('Called, wants a quote')
    await mine.getByRole('button', { name: 'Add' }).click()
    await expect(mine.getByText('Called, wants a quote')).toBeVisible()
    await mine.getByLabel('Status').selectOption('qualified')
    await mine.getByRole('button', { name: 'Save' }).click()
    await expect(mine).toBeHidden()
    await member
      .getByRole('row', { name: new RegExp(`Journey lead ${stamp}`) })
      .getByRole('cell', { name: 'qualified', exact: true })
      .click()
    await member.getByRole('dialog', { name: 'Edit lead' }).getByRole('button', { name: 'Convert to deal' }).click()
    await expect(member.getByRole('dialog', { name: 'Edit lead' })).toBeHidden()

    const { accessToken } = (await (await member.request.post('/api/v1/auth/refresh')).json()).data
    const deals = (
      await (
        await member.request.get('/api/v1/deals?limit=50', { headers: { Authorization: `Bearer ${accessToken}` } })
      ).json()
    ).data
    expect(deals.map((/** @type {{ title: string }} */ d) => d.title)).toContain(`Journey lead ${stamp}`)
  } finally {
    await managerCtx.close()
    await memberCtx.close()
  }
})

test('create, edit, clear and reload, for every record type', async ({ page }) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const { auth } = await register(page, 'records', stamp)
  const get = async (/** @type {string} */ path) =>
    (await (await page.request.get(`/api/v1${path}`, { headers: auth })).json()).data
  const dialog = (/** @type {string} */ name) => page.getByRole('dialog', { name })

  await test.step('contact: title set, then cleared', async () => {
    await page.goto('/contacts')
    await page.getByRole('button', { name: 'New contact' }).first().click()
    await dialog('New contact').getByLabel('Name').fill(`Cora Contact ${stamp}`)
    await dialog('New contact').getByLabel('Title').fill('VP Sales')
    await dialog('New contact').getByRole('button', { name: 'Create' }).click()
    await expect(dialog('New contact')).toBeHidden()
    await page
      .getByRole('row', { name: new RegExp(`Cora Contact ${stamp}`) })
      .getByRole('cell')
      .first()
      .click()
    await dialog('Edit contact').getByLabel('Name').fill(`Cora Contact ${stamp} Jr`)
    await dialog('Edit contact').getByLabel('Title').fill('')
    await dialog('Edit contact').getByRole('button', { name: 'Save' }).click()
    await expect(dialog('Edit contact')).toBeHidden()
    await page.reload()
    const stored = (await get('/contacts?limit=50')).find(
      (/** @type {any} */ c) => c.name === `Cora Contact ${stamp} Jr`,
    )
    expect(stored).toBeTruthy()
    expect(stored).not.toHaveProperty('title')
  })

  await test.step('company: industry set, then cleared', async () => {
    await page.goto('/companies')
    await page.getByRole('button', { name: 'New company' }).first().click()
    await dialog('New company').getByLabel('Name').fill(`Cobalt ${stamp}`)
    await dialog('New company').getByLabel('Industry').fill('Retail')
    await dialog('New company').getByRole('button', { name: 'Create' }).click()
    await expect(dialog('New company')).toBeHidden()
    await page
      .getByRole('row', { name: new RegExp(`Cobalt ${stamp}`) })
      .getByRole('cell')
      .first()
      .click()
    await dialog('Edit company').getByLabel('Industry').fill('')
    await dialog('Edit company').getByRole('button', { name: 'Save' }).click()
    await expect(dialog('Edit company')).toBeHidden()
    await page.reload()
    const stored = (await get('/companies?limit=50')).find((/** @type {any} */ c) => c.name === `Cobalt ${stamp}`)
    expect(stored).not.toHaveProperty('industry')
  })

  await test.step('deal: value edited, company set, then cleared', async () => {
    await page.goto('/deals')
    await page
      .getByRole('button', { name: /new deal|create your first deal/i })
      .first()
      .click()
    await dialog('New deal').getByLabel('Title').fill(`Deal ${stamp}`)
    await dialog('New deal').getByLabel('Value').fill('100')
    await dialog('New deal').getByRole('combobox', { name: 'Company' }).fill('Cobalt')
    await page.getByRole('option', { name: `Cobalt ${stamp}` }).click()
    await dialog('New deal').getByRole('button', { name: 'Create' }).click()
    await expect(dialog('New deal')).toBeHidden()
    // Desktop shows the board: the deal's own dialog opens from its id.
    const made = (await get('/deals?limit=50')).find((/** @type {any} */ d) => d.title === `Deal ${stamp}`)
    await page.goto(`/deals?open=${made._id}`)
    await dialog('Edit deal').getByLabel('Value').fill('250')
    await dialog('Edit deal').getByRole('combobox', { name: 'Company' }).click()
    await page.getByRole('option', { name: 'None' }).click()
    await dialog('Edit deal').getByRole('button', { name: 'Save' }).click()
    await expect(dialog('Edit deal')).toBeHidden()
    await page.reload()
    const stored = (await get('/deals?limit=50')).find((/** @type {any} */ d) => d.title === `Deal ${stamp}`)
    expect(stored.value).toBe(250)
    expect(stored.companyId ?? null).toBeNull()
  })

  await test.step('task: description and due date set, then cleared', async () => {
    await page.goto('/tasks')
    await page.getByRole('button', { name: 'New task' }).first().click()
    await dialog('New task').getByLabel('Title').fill(`Task ${stamp}`)
    await dialog('New task').getByLabel('Description').fill('Ring them')
    await dialog('New task').getByLabel('Due date').fill('2027-03-01')
    await dialog('New task').getByRole('button', { name: 'Create' }).click()
    await expect(dialog('New task')).toBeHidden()
    await page
      .getByRole('row', { name: new RegExp(`Task ${stamp}`) })
      .getByRole('cell', { name: `Task ${stamp}` })
      .click()
    await dialog('Edit task').getByLabel('Description').fill('')
    await dialog('Edit task').getByLabel('Due date').fill('')
    await dialog('Edit task').getByRole('button', { name: 'Save' }).click()
    await expect(dialog('Edit task')).toBeHidden()
    await page.reload()
    const stored = (await get('/activities?type=task&limit=50')).find(
      (/** @type {any} */ a) => a.title === `Task ${stamp}`,
    )
    expect(stored).not.toHaveProperty('description')
    expect(stored).not.toHaveProperty('dueDate')
  })

  await test.step('event: end set, then cleared', async () => {
    await page.goto('/calendar')
    await page.getByRole('button', { name: /^15\b/ }).first().click()
    await dialog('New event').getByLabel('Title').fill(`Event ${stamp}`)
    await dialog('New event').getByLabel(/Ends/).fill('2027-03-15T11:00')
    await dialog('New event').getByRole('button', { name: 'Create' }).click()
    await expect(dialog('New event')).toBeHidden()
    const made = (await get('/activities?type=event&limit=50')).find(
      (/** @type {any} */ a) => a.title === `Event ${stamp}`,
    )
    expect(made.endAt).toBeTruthy()
    await page.getByText(`Event ${stamp}`).first().click()
    await dialog('Edit event').getByLabel(/Ends/).fill('')
    await dialog('Edit event').getByRole('button', { name: 'Save' }).click()
    await expect(dialog('Edit event')).toBeHidden()
    await page.reload()
    const stored = (await get('/activities?type=event&limit=50')).find(
      (/** @type {any} */ a) => a.title === `Event ${stamp}`,
    )
    expect(stored).not.toHaveProperty('endAt')
  })
})

test('the worker stops, a brief is requested, the worker comes back and the brief arrives', async ({
  page,
  request,
}) => {
  const stamp = Date.now() + Math.floor(Math.random() * 1000)
  const { auth } = await register(page, 'worker', stamp)
  const lead = await page.request.post('/api/v1/leads', { headers: auth, data: { name: `Briefed ${stamp}` } })
  const id = (await lead.json()).data._id
  const control = async (/** @type {'stop' | 'start'} */ action) =>
    (await (await request.post(`${CONTROL}/worker`, { data: { action } })).json()).running
  try {
    expect(await control('stop')).toBe(false)
    await page.goto(`/leads/${id}`)
    const accepted = page.waitForResponse((r) => r.url().includes('/brief') && r.status() === 202)
    await page.getByRole('button', { name: 'Generate brief' }).click()
    const { jobId } = (await (await accepted).json()).data
    // Nothing runs it. No amount of waiting proves a negative, so check the cause instead: the control port reported the
    // worker process gone (above), and the server's own record of the job is still `queued`, never `running`.
    await expect(page.getByRole('status')).toContainText('Generating')
    const job = await page.request.get(`/api/v1/ai/jobs/${jobId}`, { headers: auth })
    expect((await job.json()).data.state).toBe('queued')
    await expect(page.getByRole('heading', { name: 'Follow-up email (draft)' })).toHaveCount(0)

    expect(await control('start')).toBe(true)
    await expect(page.getByRole('heading', { name: 'Follow-up email (draft)' })).toBeVisible({ timeout: 30_000 })
  } finally {
    await control('start')
  }
})
