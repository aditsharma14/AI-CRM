// Dashboard on a phone: the page header, a month chart that scrolls inside its card (and is reachable by keyboard),
// and no legacy `dark:*-dark` classes (the tokens switch themes now).
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import DashboardPage from './DashboardPage.jsx'

const months = Array.from({ length: 12 }, (_, i) => ({
  _id: { year: 2026, month: i + 1, status: 'won' },
  count: 1,
  totals: [{ currency: 'USD', value: 1000 * (i + 1) }],
}))

function serve() {
  server.use(
    http.get(`${API}/dashboard/overview`, () =>
      ok({ leadsByStatus: { new: 2 }, dealsByStage: [], openPipelineTotals: [], recentActivity: [] }),
    ),
    http.get(`${API}/dashboard/reports`, () => ok({ winRate: 1, won: 12, lost: 0, wonLostByMonth: months })),
    http.get(`${API}/org/pipeline-stages`, () => ok([])),
  )
}

describe('Dashboard on a phone', () => {
  it('has the Dashboard h1 above its tabs', async () => {
    serve()
    renderWithProviders(<DashboardPage />, { session: makeUser('owner') })
    expect(await screen.findByRole('heading', { level: 1, name: 'Dashboard' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Overview' })).toBeInTheDocument()
  })

  it('the month chart scrolls inside its card and can be focused', async () => {
    serve()
    const user = userEvent.setup()
    renderWithProviders(<DashboardPage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('tab', { name: 'Reports' }))
    const chart = await screen.findByRole('region', { name: 'Won vs. lost by month' })
    expect(chart).toHaveAttribute('tabindex', '0')
    expect(chart.className).toContain('overflow-x-auto')
  })

  it('uses no legacy dark: colour classes', async () => {
    serve()
    const { container } = renderWithProviders(<DashboardPage />, { session: makeUser('owner') })
    await screen.findByText('Leads by status')
    expect(container.innerHTML).not.toMatch(/dark:/)
  })
})
