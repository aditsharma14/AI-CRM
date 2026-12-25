// Pipeline: a stage move that loses a race (409 CONFLICT) tells the user, closes the stale dialog and refetches the deals
// and the pipeline, so the table shows what the other person did.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, ok, page, server } from '../../../tests/server.js'
import { toastRegion } from '../../../tests/toast.js'
import PipelinePage from './PipelinePage.jsx'

const DEAL = { _id: 'd1', title: 'Big deal', value: 100, stageKey: 'new', ownerId: '60a000000000000000000001' }
const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'qualified', label: 'Qualified', order: 1 },
  { key: 'won', label: 'Closed Won', order: 2, closes: 'won' },
  { key: 'lost', label: 'Closed Lost', order: 3, closes: 'lost' },
]

describe('Pipeline when a stage move loses a race', () => {
  it('shows a toast, closes the dialog, and refetches the deals and the pipeline', async () => {
    const state = { rows: [DEAL], deals: 0, stages: 0 }
    server.use(
      http.get(`${API}/deals`, () => {
        state.deals += 1
        return page(state.rows)
      }),
      http.get(`${API}/notes`, () => page([])),
      http.get(`${API}/org/pipeline-stages`, () => {
        state.stages += 1
        return ok(STAGES)
      }),
      http.patch(`${API}/deals/:id/move-stage`, () => {
        state.rows = [{ ...DEAL, stageKey: 'lost', status: 'lost' }] // the other person's move
        return fail(409, 'CONFLICT', 'This deal was moved by someone else. Reload it and try again.')
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('cell', { name: 'Big deal' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit deal' }))
    const [dealsBefore, stagesBefore] = [state.deals, state.stages]

    await user.selectOptions(dialog.getByLabelText('Stage'), 'qualified')
    await user.click(dialog.getByRole('button', { name: 'Save' }))

    expect(await (await toastRegion()).findByText(/This deal was moved by someone else/)).toBeInTheDocument()
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit deal' })).toBeNull())
    await waitFor(() => expect(state.deals).toBeGreaterThan(dealsBefore))
    await waitFor(() => expect(state.stages).toBeGreaterThan(stagesBefore))
    expect(await screen.findByRole('row', { name: /Big deal/ })).toHaveTextContent('Closed Lost')
  })

  it('other failures keep the dialog and show no toast', async () => {
    server.use(
      http.get(`${API}/deals`, () => page([DEAL])),
      http.get(`${API}/notes`, () => page([])),
      http.get(`${API}/org/pipeline-stages`, () => ok(STAGES)),
      http.patch(`${API}/deals/:id/move-stage`, () => fail(403, 'FORBIDDEN', 'You can only change records you own.')),
    )
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: makeUser('owner') })
    await user.click(await screen.findByRole('cell', { name: 'Big deal' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit deal' }))

    await user.selectOptions(dialog.getByLabelText('Stage'), 'qualified')
    await user.click(dialog.getByRole('button', { name: 'Save' }))

    expect(await dialog.findByRole('alert')).toHaveTextContent('You can only change records you own.')
    expect((await toastRegion()).queryByText(/moved by someone else/)).toBeNull()
  })
})
