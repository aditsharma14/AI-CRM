// Changing the password signs this device out too (plan 80 D12, ADR 0041): the server refuses every token signed before the
// change, this one included, so the page says so and goes to sign-in instead of waiting for the next request to fail.
import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { serveSession } from '../../../tests/render.jsx'
import { API, fail, ok, server } from '../../../tests/server.js'
import ProtectedRoute from '../../components/ProtectedRoute.jsx'
import { SessionProvider } from '../../context/SessionContext.jsx'
import { queryClient } from '../../lib/queryClient.js'
import ProfileTab from './ProfileTab.jsx'

function SignIn() {
  const { state } = useLocation()
  return <p>Sign-in page. {state?.notice}</p>
}

function renderProfile() {
  serveSession(makeUser('member'))
  server.use(http.post(`${API}/auth/logout`, () => ok(null)))
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/settings']}>
        <SessionProvider>
          <Routes>
            <Route path="/login" element={<SignIn />} />
            <Route element={<ProtectedRoute />}>
              <Route path="/settings" element={<ProfileTab />} />
            </Route>
          </Routes>
        </SessionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function submit(user) {
  await user.type(await screen.findByLabelText('Current password'), 'old-password')
  await user.type(screen.getByLabelText('New password'), 'new-password-1')
  await user.type(screen.getByLabelText('Confirm new password'), 'new-password-1')
  await user.click(screen.getByRole('button', { name: 'Change password' }))
}

describe('Profile → change password, after it worked', () => {
  it('signs this device out and sends it to sign-in with the new-password notice', async () => {
    server.use(http.patch(`${API}/org/me/password`, () => ok(null)))
    renderProfile()
    await submit(userEvent.setup())
    expect(await screen.findByText(/Sign-in page\. Password changed\. Sign in with your new password\./)).toBeVisible()
    expect(screen.queryByText(/stay signed in/)).toBeNull()
  })

  it('a change that lost to another one (409) keeps the form and says so', async () => {
    server.use(
      http.patch(`${API}/org/me/password`, () =>
        fail(409, 'CONFLICT', 'Your password was changed by another request. Sign in again.'),
      ),
    )
    renderProfile()
    await submit(userEvent.setup())
    expect(await screen.findByRole('alert')).toHaveTextContent('changed by another request')
    await waitFor(() => expect(screen.getByLabelText('Current password')).toBeInTheDocument())
    expect(screen.queryByText(/Sign-in page/)).toBeNull()
  })
})
