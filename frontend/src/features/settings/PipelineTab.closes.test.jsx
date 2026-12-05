// Settings → Pipeline: saving renamed stage labels sends every stage's `closes` back as it was read, so a rename can't
// un-flag the closing stages.
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import PipelineTab from './PipelineTab.jsx'

const STAGES = [
  { key: 'new', label: 'New', order: 0 },
  { key: 'won', label: 'Won (not a close)', order: 1, closes: null },
  { key: 'signed', label: 'Signed', order: 2, closes: 'won' },
  { key: 'lost', label: 'Closed Lost', order: 3, closes: 'lost' },
]

describe('PipelineTab', () => {
  it('keeps closes on every stage when a label is renamed and saved', async () => {
    let sent
    server.use(
      http.get(`${API}/org/pipeline-stages`, () => ok(STAGES)),
      http.get(`${API}/org/email-templates`, () => ok([])),
      http.patch(`${API}/org/pipeline-stages`, async ({ request }) => {
        sent = await request.json()
        return ok(sent)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<PipelineTab />, { session: makeUser('owner') })
    const input = await screen.findByRole('textbox', { name: 'Label for stage signed' })
    await user.clear(input)
    await user.type(input, 'Deal signed')
    await user.click(screen.getByRole('button', { name: 'Save stage names' }))

    await screen.findByRole('textbox', { name: 'Label for stage signed' })
    expect(sent).toEqual(STAGES.map((s) => (s.key === 'signed' ? { ...s, label: 'Deal signed' } : s)))
  })
})
