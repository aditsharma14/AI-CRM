// @ts-check
// The demo sign-in (ADR 0032): on a server started with DEMO_MODE the login page offers one button per role; each fills
// the form, and Sign in goes through the normal login endpoint. The e2e API seeds the demo organisations with throwaway
// passwords (backend/scripts/e2e-server.js).
import { expect, test } from '@playwright/test'

for (const role of ['Owner', 'Manager', 'Member']) {
  test(`Try as ${role} signs in as that role`, async ({ page }) => {
    await page.goto('/login')
    await page.getByRole('button', { name: `Try as ${role}` }).click()
    await expect(page.getByLabel('Email')).toHaveValue(`${role.toLowerCase()}@nimbus-demo.example.com`)
    await page.getByRole('button', { name: 'Sign in' }).click()
    await expect(page).toHaveURL('/')
    // The signed-in shell shows the demo organisation's data.
    await expect(page.getByRole('navigation').first()).toBeVisible()
    // A demo account may not change its password (the guard answers 403 DEMO_READ_ONLY).
    const status = await page.evaluate(async () => {
      const refreshed = await fetch('/api/v1/auth/refresh', { method: 'POST' })
      const token = (await refreshed.json()).data.accessToken
      const res = await fetch('/api/v1/org/me/password', {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword: 'x', newPassword: 'another-long-password' }),
      })
      return res.status
    })
    expect(status).toBe(403)
  })
}
