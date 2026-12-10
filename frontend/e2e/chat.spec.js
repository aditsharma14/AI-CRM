// @ts-check
// The chat end to end, on the fake provider: register, create a lead, ask about it, follow the citation chip to the
// lead, rate the answer (kept after a reload), stop an answer, and delete a thread. Real UI, real API, real AI
// service and worker; an axe scan of the empty page and of a page with an answer.
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

/**
 * @param {import('@playwright/test').Page} page
 * @param {string} where
 *
 * Fails the test on any accessibility violation axe finds inside the page's <main>, naming each rule. The app shell
 * (header buttons) has its own open finding in docs/known-issues.md; this checks the chat.
 */
async function expectNoA11yViolations(page, where) {
  const { violations } = await new AxeBuilder({ page })
    .include('main')
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze()
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
    `axe on ${where}`,
  ).toEqual([])
}

test('chat answers from a record, cites it, takes feedback, stops, and deletes a thread', async ({ page }) => {
  const stamp = Date.now()
  const leadName = `Meera Kulkarni ${stamp}`
  const question = `What is the status of ${leadName}?`
  const message = page.getByRole('textbox', { name: 'Message' })
  /** A saved thread's button (exact: the delete button's name contains the title too). */
  /** @param {string} title */
  const thread = (title) => page.getByRole('button', { name: title, exact: true })

  await test.step('register and create a lead', async () => {
    await page.goto('/register')
    await page.getByLabel('Organization name').fill(`Chat Org ${stamp}`)
    await page.getByLabel('Your name').fill('Erin Owner')
    await page.getByLabel('Email').fill(`chat.${stamp}@e2e.test`)
    await page.getByLabel('Password').fill('correct-horse-battery')
    await page.getByRole('button', { name: /create/i }).click()
    await expect(page).toHaveURL('/')

    await page.getByRole('navigation').first().getByRole('link', { name: 'Leads' }).click()
    await page.getByRole('button', { name: 'New lead' }).click()
    const create = page.getByRole('dialog', { name: 'New lead' })
    await create.getByLabel('Name').fill(leadName)
    await create.getByRole('button', { name: 'Create' }).click()
    await expect(create).toBeHidden()
  })

  await test.step('the empty chat page has no accessibility violations', async () => {
    await page.getByRole('navigation').first().getByRole('link', { name: 'Chat' }).click()
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible()
    await expect(message).toBeVisible()
    await expectNoA11yViolations(page, 'the empty chat page')
  })

  /** Asks in a new thread until the record has been indexed by the worker and the answer cites it. */
  /** @type {import('@playwright/test').Locator} */
  let reply
  await test.step('ask: the answer streams in and cites the lead', async () => {
    for (let attempt = 0; attempt < 12; attempt++) {
      await page.getByRole('button', { name: 'New chat' }).click()
      await message.fill(question)
      await message.press('Enter') // Enter sends
      reply = page.getByRole('article', { name: 'Assistant answer' }).last()
      await expect(reply.getByRole('button', { name: 'Copy answer' })).toBeVisible()
      if ((await reply.getByRole('link', { name: new RegExp(leadName) }).count()) > 0) break
      await page.waitForTimeout(1000) // not indexed yet: the worker polls every 100 ms
    }
    await expect(reply.getByRole('link', { name: new RegExp(leadName) })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    await expectNoA11yViolations(page, 'a chat page with an answer')
  })

  await test.step('the citation chip opens the lead', async () => {
    await reply.getByRole('link', { name: new RegExp(leadName) }).click()
    await expect(page).toHaveURL(/\/leads\/[0-9a-f]{24}$/)
    await expect(page.getByRole('heading', { name: leadName })).toBeVisible()
    await page.goBack()
    await expect(page.getByRole('heading', { name: 'Chat' })).toBeVisible()
    await thread(question).first().click()
    reply = page.getByRole('article', { name: 'Assistant answer' }).last()
    await expect(reply.getByRole('link', { name: new RegExp(leadName) })).toBeVisible()
  })

  await test.step('feedback is saved and is still there after a reload', async () => {
    await reply.getByRole('button', { name: 'Good answer' }).click()
    await expect(reply.getByRole('button', { name: 'Good answer' })).toHaveAttribute('aria-pressed', 'true')
    await page.reload()
    await thread(question).first().click()
    await expect(
      page.getByRole('article', { name: 'Assistant answer' }).last().getByRole('button', { name: 'Good answer' }),
    ).toHaveAttribute('aria-pressed', 'true')
  })

  await test.step('Stop ends the answer cleanly, and the chat still works after it', async () => {
    // The fake provider answers in a few milliseconds, so whether Stop lands before the end is a race: either way the
    // composer must return to Send with no error. The deterministic Stop test is the component test (ChatPage.test.jsx).
    await page.getByRole('button', { name: 'New chat' }).click()
    await message.fill('Tell me about the weather')
    await message.press('Enter')
    const stop = page.getByRole('button', { name: 'Stop' })
    if (await stop.isVisible().catch(() => false)) await stop.click({ timeout: 500 }).catch(() => {})
    await expect(page.getByRole('button', { name: 'Send' })).toBeVisible()
    await expect(page.getByRole('alert')).toHaveCount(0)
    await message.fill(question)
    await message.press('Enter')
    await expect(
      page.getByRole('article', { name: 'Assistant answer' }).last().getByRole('button', { name: 'Copy answer' }),
    ).toBeVisible()
  })

  await test.step('delete a thread: confirmed, gone, and gone after a reload', async () => {
    const weather = thread('Tell me about the weather')
    await expect(weather).toBeVisible()
    await page.getByRole('button', { name: 'Delete conversation "Tell me about the weather"' }).click()
    const confirm = page.getByRole('dialog', { name: 'Delete this conversation?' })
    await confirm.getByRole('button', { name: 'Cancel' }).click()
    await expect(weather).toBeVisible() // cancelled: still there
    await page.getByRole('button', { name: 'Delete conversation "Tell me about the weather"' }).click()
    await page
      .getByRole('dialog', { name: 'Delete this conversation?' })
      .getByRole('button', { name: 'Delete' })
      .click()
    await expect(weather).toHaveCount(0)
    await page.reload()
    await expect(thread(question).first()).toBeVisible()
    await expect(thread('Tell me about the weather')).toHaveCount(0)
  })
})
