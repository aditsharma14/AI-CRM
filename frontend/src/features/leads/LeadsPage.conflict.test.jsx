// Leads: an edit sends only the fields the user changed plus the updatedAt they saw; a colleague's earlier save is a
// 409, shown next to what the user typed, which stays in the form.
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, fail, page, server } from '../../../tests/server.js'
import LeadsPage from './LeadsPage.jsx'

const LEAD = {
  _id: 'l1',
  name: 'Acme',
  phone: '',
  status: 'new',
  score: 0,
  ownerId: '60a000000000000000000001',
  createdAt: '2026-10-01',
  updatedAt: '2026-10-01T10:00:00.000Z',
}

async function open(patch) {
  const sent = []
  server.use(
    http.get(`${API}/leads`, () => page([LEAD])),
    http.get(`${API}/notes`, () => page([])),
    http.patch(`${API}/leads/:id`, async ({ request }) => {
      sent.push(await request.json())
      return patch()
    }),
  )
  const user = userEvent.setup()
  renderWithProviders(<LeadsPage />, { session: makeUser('owner') })
  await user.click(await screen.findByRole('cell', { name: 'Acme', hidden: true }))
  return { user, sent, dialog: within(await screen.findByRole('dialog', { name: 'Edit lead' })) }
}

describe('Leads: editing', () => {
  it('sends only the changed field and the updatedAt it saw', async () => {
    const { user, sent, dialog } = await open(() =>
      HttpResponse.json({ success: true, data: LEAD, error: null, meta: null }),
    )
    await user.type(dialog.getByLabelText('Phone'), '555-0100')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await screen.findByRole('cell', { name: 'Acme', hidden: true })
    expect(sent).toEqual([{ phone: '555-0100', ifUpdatedAt: LEAD.updatedAt }])
  })

  it('sends nothing when nothing changed', async () => {
    const { user, sent, dialog } = await open(() =>
      HttpResponse.json({ success: true, data: LEAD, error: null, meta: null }),
    )
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await new Promise((r) => setTimeout(r, 50))
    expect(sent).toEqual([])
    expect(screen.queryByRole('dialog', { name: 'Edit lead' })).not.toBeInTheDocument()
  })

  it('a 409 shows both versions, keeps the typed text, and "Keep my changes" saves again with the latest token', async () => {
    const latest = { ...LEAD, phone: '999', updatedAt: '2026-10-01T11:00:00.000Z' }
    let calls = 0
    server.use(
      http.get(`${API}/leads/l1`, () => HttpResponse.json({ success: true, data: latest, error: null, meta: null })),
    )
    const { user, sent, dialog } = await open(() =>
      ++calls === 1
        ? fail(409, 'STALE_SAVE', 'Someone else changed this record since you opened it. Reload to see their version.')
        : HttpResponse.json({ success: true, data: { ...latest, phone: '555-0100' }, error: null, meta: null }),
    )
    await user.type(dialog.getByLabelText('Phone'), '555-0100')
    await user.click(dialog.getByRole('button', { name: 'Save' }))

    expect(await dialog.findByText(/Someone else changed this record while you were editing/)).toBeInTheDocument()
    expect(await dialog.findByText('999')).toBeInTheDocument() // theirs
    expect(dialog.getByLabelText('Phone')).toHaveValue('555-0100') // yours, still typed
    expect(dialog.getByRole('cell', { name: 'Phone' })).toBeInTheDocument() // a label, not a field name

    await user.click(dialog.getByRole('button', { name: /Keep my changes/ }))
    expect(await dialog.findByText(/Nothing is saved until you press Save/)).toBeInTheDocument()
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await screen.findByRole('cell', { name: 'Acme', hidden: true })
    expect(sent).toEqual([
      { phone: '555-0100', ifUpdatedAt: LEAD.updatedAt },
      { phone: '555-0100', ifUpdatedAt: latest.updatedAt },
    ])
  })

  it('"Use their version" loads the colleague\'s text into the form', async () => {
    const latest = { ...LEAD, phone: '999', updatedAt: '2026-10-01T11:00:00.000Z' }
    server.use(
      http.get(`${API}/leads/l1`, () => HttpResponse.json({ success: true, data: latest, error: null, meta: null })),
    )
    const { user, dialog } = await open(() => fail(409, 'STALE_SAVE', 'Someone else changed this record.'))
    await user.type(dialog.getByLabelText('Phone'), '555-0100')
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await user.click(await dialog.findByRole('button', { name: 'Use their version' }))
    expect(dialog.getByLabelText('Phone')).toHaveValue('999')
    expect(dialog.queryByText(/while you were editing/)).not.toBeInTheDocument()
  })
})
