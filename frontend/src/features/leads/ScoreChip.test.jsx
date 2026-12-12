// The win-probability chip: hot from 66%, warm from 33%, a dash when a lead has no score, and the reasons on the
// lead's page (each says whether it raised or lowered the score).
import { render, screen, within } from '@testing-library/react'
import { http } from 'msw'
import { Route, Routes } from 'react-router-dom'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../../tests/server.js'
import LeadDetailPage from './LeadDetailPage.jsx'
import { scoreBand } from './scoreBand.js'
import { ScoreChip, ScoreReasons } from './ScoreChip.jsx'

const PREDICTION = {
  probability: 0.72,
  reasons: [
    { feature: 'source_referral', label: 'Came from a referral', direction: 'up' },
    { feature: 'days_since_touch', label: 'Days since the last activity or note', direction: 'down' },
  ],
  model: 'lead-score-v1',
  scoredAt: '2026-11-05T09:00:00.000Z',
}

describe('scoreBand', () => {
  it.each([
    [0.66, 'hot'],
    [0.9, 'hot'],
    [0.659, 'warm'],
    [0.33, 'warm'],
    [0.329, 'cool'],
    [0, 'cool'],
  ])('%s is %s', (p, band) => {
    expect(scoreBand(p).band).toBe(band)
  })
})

describe('ScoreChip', () => {
  it('shows the band and the percentage, with a text label for screen readers', () => {
    render(<ScoreChip prediction={PREDICTION} />)
    expect(screen.getByText(/hot 72%/)).toBeInTheDocument()
    expect(screen.getByText('Win chance:')).toHaveClass('sr-only')
  })

  it('a lead nobody has scored shows a dash, not zero', () => {
    render(<ScoreChip prediction={undefined} />)
    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText(/%/)).not.toBeInTheDocument()
  })
})

describe('ScoreReasons', () => {
  it('lists why, marks each as raising or lowering, and says it is an estimate', () => {
    render(<ScoreReasons prediction={PREDICTION} />)
    const items = within(screen.getByRole('list')).getAllByRole('listitem')
    expect(items).toHaveLength(2)
    expect(within(items[0]).getByLabelText('raises the score')).toBeInTheDocument()
    expect(within(items[1]).getByLabelText('lowers the score')).toBeInTheDocument()
    expect(screen.getByText(/not a promise/)).toHaveTextContent('lead-score-v1')
  })

  it('renders nothing for an unscored lead', () => {
    const { container } = render(<ScoreReasons prediction={undefined} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('on the lead page', () => {
  it('shows the chip next to the status and the reasons beside the brief', async () => {
    const id = 'a'.repeat(24)
    server.use(
      http.get(`${API}/leads/:id`, () =>
        id
          ? ok({
              _id: id,
              name: 'Ravi',
              status: 'qualified',
              score: 0,
              createdAt: '2026-10-01T09:00:00.000Z',
              prediction: PREDICTION,
            })
          : fail(404, 'NOT_FOUND', 'x'),
      ),
      http.get(`${API}/activities`, () => page([])),
      http.get(`${API}/notes`, () => page([])),
      http.get(`${API}/config`, () => ok({ emailEnabled: false, aiEnabled: false })),
    )
    renderWithProviders(
      <Routes>
        <Route path="/leads/:id" element={<LeadDetailPage />} />
      </Routes>,
      { session: makeUser('member'), route: `/leads/${id}` },
    )
    expect(await screen.findByRole('heading', { name: 'Ravi' })).toBeInTheDocument()
    expect((await screen.findAllByText(/hot 72%/)).length).toBe(2)
    expect(screen.getByText('Came from a referral')).toBeInTheDocument()
  })
})
