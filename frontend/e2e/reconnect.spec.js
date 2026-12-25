// @ts-check
// A refresh the server cannot answer does not sign anyone out: 503, 429 and a dropped connection are retried and the session
// comes back; only a 401 ends it (plan 80 review of stage 3). Run once in a real browser, with the refresh answers scripted.
import { expect, test } from '@playwright/test'

test('401 ends the session; 503, 429 and offline keep it, show "Reconnecting" and recover', async ({
  page,
  context,
  request,
}) => {
  const stamp = Date.now()
  const email = `reconnect.${stamp}@e2e.test`
  await page.goto('/register')
  await page.getByLabel('Organization name').fill(`Reconnect Org ${stamp}`)
  await page.getByLabel('Your name').fill('Rae Connect')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Password').fill('old-horse-battery')
  await page.getByRole('button', { name: /create/i }).click()
  await expect(page).toHaveURL('/')
  expect(request).toBeTruthy()

  /** Reloads with the refresh scripted: each answer is used once, then the real server answers. */
  /** @param {Array<{ status: number, headers?: Record<string, string> } | 'abort' | null>} answers */
  async function reloadWith(answers) {
    let n = 0
    await page.route('**/api/v1/auth/refresh', async (route) => {
      const answer = answers[n++]
      if (answer === 'abort') return route.abort('connectionrefused')
      if (answer)
        return route.fulfill({
          status: answer.status,
          headers: answer.headers ?? {},
          contentType: 'application/json',
          body: JSON.stringify({ success: false, data: null, error: { code: 'X', message: 'x' }, meta: null }),
        })
      return route.continue()
    })
    await page.reload()
  }

  /** @type {Array<[string, Parameters<typeof reloadWith>[0]]>} */
  const scripts = [
    ['503', [{ status: 503 }, { status: 503 }, null]],
    ['429', [{ status: 429, headers: { 'retry-after': '1' } }, null]],
    ['a dropped connection', ['abort', 'abort', null]],
  ]
  for (const [label, answers] of scripts) {
    await test.step(`${label}: "Reconnecting" shows, then the signed-in app is back`, async () => {
      await page.unroute('**/api/v1/auth/refresh')
      await reloadWith(answers)
      await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toBeVisible()
      await expect(page.getByText(/browsing Nimbus CRM without an account/)).toHaveCount(0)
      await expect(page.getByRole('status').filter({ hasText: 'Reconnecting' })).toHaveCount(0, { timeout: 30_000 })
      await expect(page.getByRole('navigation').first()).toBeVisible()
      await expect(page.getByText(/browsing Nimbus CRM without an account/)).toHaveCount(0)
    })
  }

  await test.step('offline for the whole reload, then back online: the session is restored', async () => {
    await page.unroute('**/api/v1/auth/refresh')
    await context.setOffline(true)
    await page.reload().catch(() => {})
    await context.setOffline(false)
    await page.reload()
    await expect(page.getByText(/browsing Nimbus CRM without an account/)).toHaveCount(0)
  })

  await test.step('a 401 ends it: the guest banner shows', async () => {
    await page.unroute('**/api/v1/auth/refresh')
    await reloadWith([{ status: 401 }])
    await expect(page.getByText(/browsing Nimbus CRM without an account/)).toBeVisible()
  })
})
