// On a server started with DEMO_MODE the sign-in page offers "Try as Owner / Manager / Member": a click fills the form
// (the same login endpoint and throttle then run on Sign in). On a plain server there are no buttons.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import { LoginPage } from './AuthPages.jsx'

const ACCOUNTS = [
  { role: 'owner', label: 'Owner', email: 'owner@nimbus-demo.example.com', password: 'throwaway-owner-1' },
  { role: 'manager', label: 'Manager', email: 'manager@nimbus-demo.example.com', password: 'throwaway-manager-1' },
  { role: 'member', label: 'Member', email: 'member@nimbus-demo.example.com', password: 'throwaway-member-1' },
]

describe('demo sign-in buttons', () => {
  it('fill the form for the chosen role and sign in through the normal endpoint', async () => {
    const posted = []
    server.use(
      http.get(`${API}/config`, () => ok({ emailEnabled: false })),
      http.get(`${API}/auth/demo`, () => ok({ enabled: true, accounts: ACCOUNTS })),
      http.post(`${API}/auth/login`, async ({ request }) => {
        posted.push(await request.json())
        return ok({ accessToken: 'x', user: { id: '1', role: 'manager', orgId: 'o', name: 'M', email: 'm@x.test' } })
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<LoginPage />, { route: '/login' })
    await user.click(await screen.findByRole('button', { name: 'Try as Manager' }))
    expect(screen.getByLabelText('Email')).toHaveValue('manager@nimbus-demo.example.com')
    expect(screen.getByLabelText('Password')).toHaveValue('throwaway-manager-1')
    expect(screen.getAllByRole('button', { name: /^Try as/ })).toHaveLength(3)
    await user.click(screen.getByRole('button', { name: 'Sign in' }))
    await screen.findByRole('button', { name: 'Sign in' })
    expect(posted).toEqual([{ email: 'manager@nimbus-demo.example.com', password: 'throwaway-manager-1' }])
  })

  it('are absent on a server that is not a demo', async () => {
    server.use(http.get(`${API}/config`, () => ok({ emailEnabled: false })))
    renderWithProviders(<LoginPage />, { route: '/login' })
    await screen.findByRole('button', { name: 'Sign in' })
    expect(screen.queryByRole('button', { name: /^Try as/ })).toBeNull()
  })
})
