// A converted lead is edited without a status: only the convert action sets "converted", and the API refuses it as a write (audit R1-03).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, page, server } from '../../../tests/server.js'
import LeadsPage from './LeadsPage.jsx'

const lead = (status) => ({
  _id: 'l1',
  name: 'Acme',
  status,
  score: 0,
  ownerId: '60a000000000000000000001',
  createdAt: '2026-10-01',
})

async function open(status) {
  let patched
  server.use(
    http.get(`${API}/leads`, () => page([lead(status)])),
    http.get(`${API}/notes`, () => page([])),
    http.patch(`${API}/leads/:id`, async ({ request }) => {
      patched = await request.json()
      return HttpResponse.json({ success: true, data: { ...lead(status), ...patched }, error: null, meta: null })
    }),
  )
  const user = userEvent.setup()
  renderWithProviders(<LeadsPage />, { session: makeUser('owner') })
  await user.click(await screen.findByRole('cell', { name: 'Acme', hidden: true }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Edit lead' }))
  return { user, dialog, sent: () => patched }
}

describe('editing a lead and its status', () => {
  it('offers every status except converted on a lead that is not converted', async () => {
    const { dialog } = await open('new')
    const options = within(dialog.getByLabelText('Status')).getAllByRole('option')
    expect(options.map((o) => o.textContent)).toEqual(['new', 'contacted', 'qualified', 'unqualified'])
  })

  it('a converted lead has no status field, and saving sends no status', async () => {
    const { user, dialog, sent } = await open('converted')
    expect(dialog.queryByLabelText('Status')).not.toBeInTheDocument()
    await user.clear(dialog.getByLabelText('Name'))
    await user.type(dialog.getByLabelText('Name'), 'Acme renamed')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent()).toBeDefined())
    expect(sent()).not.toHaveProperty('status')
    expect(sent().name).toBe('Acme renamed')
  })
})
