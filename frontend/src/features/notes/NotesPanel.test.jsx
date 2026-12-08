// NotesPanel's add form is validated by the shared note schema (schemas/crm.js): a blank or over-long note is refused
// in the form with a message, the trimmed text is what is sent, and the field clears only once the note is saved.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, page, server } from '../../../tests/server.js'
import NotesPanel from './NotesPanel.jsx'

function setup() {
  const posts = []
  server.use(
    http.get(`${API}/notes`, () => page([])),
    http.post(`${API}/notes`, async ({ request }) => {
      const body = await request.json()
      posts.push(body)
      return ok({ _id: 'n1', ...body }, 201)
    }),
  )
  const user = userEvent.setup()
  renderWithProviders(<NotesPanel entityType="lead" entityId="l1" />, { session: makeUser('owner') })
  return { user, posts }
}

describe('NotesPanel add form', () => {
  it('refuses an empty note in the form, and sends nothing', async () => {
    const { user, posts } = setup()
    await user.click(await screen.findByRole('button', { name: 'Add' }))
    expect(await screen.findByText('Write a note first')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'New note' })).toBeInvalid()
    expect(posts).toEqual([])
  })

  it('refuses a note of only spaces', async () => {
    const { user, posts } = setup()
    await user.type(await screen.findByRole('textbox', { name: 'New note' }), '   ')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByText('Write a note first')).toBeInTheDocument()
    expect(posts).toEqual([])
  })

  it('refuses a note over 5000 characters, naming the limit', async () => {
    const { user, posts } = setup()
    await user.click(await screen.findByRole('textbox', { name: 'New note' }))
    await user.paste('x'.repeat(5001))
    await user.click(screen.getByRole('button', { name: 'Add' }))
    expect(await screen.findByText('A note can be at most 5000 characters')).toBeInTheDocument()
    expect(posts).toEqual([])
  })

  it('sends the trimmed text and clears the field once the note is saved', async () => {
    const { user, posts } = setup()
    const field = await screen.findByRole('textbox', { name: 'New note' })
    await user.type(field, '  Called, no answer  ')
    await user.click(screen.getByRole('button', { name: 'Add' }))
    await waitFor(() => expect(posts).toEqual([{ entityType: 'lead', entityId: 'l1', body: 'Called, no answer' }]))
    await waitFor(() => expect(field).toHaveValue(''))
  })
})
