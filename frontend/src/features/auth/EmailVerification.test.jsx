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
  it('sends nothing on arrival, asks for the password, then sends it with the token once and says the address is confirmed', async () => {
    const bodies = []
    server.use(
      http.post(`${API}/auth/verify-email`, async ({ request }) => {
        bodies.push(await request.json())
        return ok(null)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: `/verify-email?token=${TOKEN}`, strict: true })
    expect(await screen.findByText('Enter the password you chose when you signed up.')).toBeInTheDocument()
    expect(bodies).toEqual([]) // a mail scanner opening the link spends nothing
    await user.type(screen.getByLabelText('Password'), 'chosen-at-signup')
    await user.click(screen.getByRole('button', { name: 'Confirm email' }))
    expect(await screen.findByText('Email confirmed')).toBeInTheDocument()
    expect(bodies).toEqual([{ token: TOKEN, password: 'chosen-at-signup' }])
    expect(screen.getByRole('link', { name: 'Go to sign in' })).toHaveAttribute('href', '/login')
  })

  it('does not send an empty password', async () => {
    let called = false
    server.use(
      http.post(`${API}/auth/verify-email`, () => {
        called = true
        return ok(null)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: `/verify-email?token=${TOKEN}` })
    await user.click(await screen.findByRole('button', { name: 'Confirm email' }))
    expect(await screen.findByText('Password is required')).toBeInTheDocument()
    expect(called).toBe(false)
  })

  it('shows the API reason, and a way on, when the link is spent or expired or the password is not the registrant’s', async () => {
    server.use(
      http.post(`${API}/auth/verify-email`, () =>
        fail(
          400,
          'INVALID_VERIFICATION_TOKEN',
          'This link is invalid, has expired, or the password is not the one chosen.',
        ),
      ),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: `/verify-email?token=${TOKEN}` })
    await user.type(await screen.findByLabelText('Password'), 'not-the-one')
    await user.click(screen.getByRole('button', { name: 'Confirm email' }))
    expect(await screen.findByText(/invalid, has expired, or the password is not the one chosen/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /ask for a new one/ })).toHaveAttribute('href', '/login')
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

  it('every refused sign-in offers the confirmation mail again, with email on, and the offer answers the same', async () => {
    const asked = []
    server.use(
      http.get(`${API}/config`, () => ok({ emailEnabled: true, aiEnabled: false })),
      http.post(`${API}/auth/login`, () =>
        fail(401, 'INVALID_CREDENTIALS', 'Invalid email or password, or the address is not confirmed yet.'),
      ),
      http.post(`${API}/auth/resend-verification`, async ({ request }) => {
        asked.push(await request.json())
        return ok(null)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: '/login' })
    await user.type(await screen.findByLabelText('Email'), 'vera@verify.test')
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText(/not confirmed yet/)).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Send the confirmation link again' }))
    await waitFor(() => expect(asked).toEqual([{ email: 'vera@verify.test' }]))
    expect(await screen.findByText(/If that address has a sign-up waiting/)).toBeInTheDocument()
  })

  it('with email off a refused sign-in is just the message: no resend offer', async () => {
    server.use(
      http.get(`${API}/config`, () => ok({ emailEnabled: false, aiEnabled: false })),
      http.post(`${API}/auth/login`, () => fail(401, 'INVALID_CREDENTIALS', 'Invalid email or password.')),
    )
    const user = userEvent.setup()
    renderWithProviders(<AuthRoutes />, { route: '/login' })
    await user.type(await screen.findByLabelText('Email'), 'vera@verify.test')
    await user.type(screen.getByLabelText('Password'), 'correct-horse-battery')
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Invalid email or password.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Send the confirmation link again' })).not.toBeInTheDocument()
  })
})
