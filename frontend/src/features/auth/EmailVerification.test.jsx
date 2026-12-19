// Email verification screens: the link page (every state), the notice after registering, and a sign-in refused as unconfirmed.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { beforeEach, describe, expect, it } from 'vitest'

import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import { LoginPage, RegisterOrgPage } from './AuthPages.jsx'
import { VerifyEmailPage } from './VerifyEmailPages.jsx'

const TOKEN = 'b'.repeat(64)

function AuthRoutes() {
  return (
    <Routes>
      <Route path="login" element={<LoginPage />} />
      <Route path="register" element={<RegisterOrgPage />} />
      <Route path="verify-email" element={<VerifyEmailPage />} />
    </Routes>
  )
}

beforeEach(() => server.use(http.get(`${API}/config`, () => ok({ emailEnabled: true }))))

describe('the verify-email page', () => {
  it('sends the token once and says the address is confirmed', async () => {
    const bodies = []
    server.use(
      http.post(`${API}/auth/verify-email`, async ({ request }) => {
        bodies.push(await request.json())
        return ok(null)
      }),
    )
    renderWithProviders(<AuthRoutes />, { route: `/verify-email?token=${TOKEN}`, strict: true })
    expect(await screen.findByText('Email confirmed')).toBeInTheDocument()
    expect(bodies).toEqual([{ token: TOKEN }])
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login')
  })

  it('shows the API reason when the link is spent or expired', async () => {
    server.use(
      http.post(`${API}/auth/verify-email`, () =>
        fail(400, 'INVALID_VERIFICATION_TOKEN', 'This verification link is invalid or has expired.'),
      ),
    )
    renderWithProviders(<AuthRoutes />, { route: `/verify-email?token=${TOKEN}` })
    expect(await screen.findByText('This link doesn’t work')).toBeInTheDocument()
    expect(screen.getByText(/invalid or has expired/)).toBeInTheDocument()
  })

  it('without a token it does not call the API', async () => {
    let called = false
    server.use(
      http.post(`${API}/auth/verify-email`, () => {
        called = true
        return ok(null)
      }),
    )
    renderWithProviders(<AuthRoutes />, { route: '/verify-email' })
    expect(await screen.findByText('The link is missing its token.', { exact: false })).toBeInTheDocument()
    expect(called).toBe(false)
  })
})

describe('registering and signing in with email on', () => {
  it('registering shows the check-your-email notice (no session) and can ask for the link again', async () => {
    const resent = []
    server.use(
      http.post(`${API}/auth/register-org`, () => ok({ verificationRequired: true }, 202)),
      http.post(`${API}/auth/resend-verification`, async ({ request }) => {
        resent.push(await request.json())
        return ok(null)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: '/register' })
    await user.type(await screen.findByLabelText('Organization name'), 'Verify Co')
    await user.type(screen.getByLabelText('Your name'), 'Vera Owner')
    await user.type(screen.getByLabelText('Email'), 'vera@verify.test')
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
    await user.click(screen.getByRole('button', { name: 'Create organization' }))

    expect(await screen.findByText('Check your email')).toBeInTheDocument()
    expect(screen.getByText(/vera@verify\.test/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Send the link again' }))
    await waitFor(() => expect(resent).toEqual([{ email: 'vera@verify.test' }]))
    expect(await screen.findByText(/a new one is on its way/)).toBeInTheDocument()
  })

  it('a sign-in refused as unconfirmed shows the same notice instead of a dead end', async () => {
    server.use(
      http.post(`${API}/auth/login`, () => fail(403, 'EMAIL_NOT_VERIFIED', 'Confirm your email address first.')),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: '/login' })
    await user.type(await screen.findByLabelText('Email'), 'vera@verify.test')
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Check your email')).toBeInTheDocument()
  })
})
