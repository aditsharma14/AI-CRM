// The Settings team and stage-name editors on React Hook Form + the shared schemas (schemas/org.js): bad input is
// refused in the form with a message, and a failed or refused save keeps what was typed.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import MembersTab from './MembersTab.jsx'
import PipelineTab from './PipelineTab.jsx'

describe('Members tab: add a team', () => {
  function setup() {
    const posts = []
    server.use(
      http.get(`${API}/org/members`, () => ok([makeMember('owner')])),
      http.get(`${API}/org/teams`, () => ok([])),
      http.post(`${API}/org/teams`, async ({ request }) => {
        const body = await request.json()
        posts.push(body)
        return ok({ _id: 't1', memberIds: [], ...body }, 201)
      }),
    )
    renderWithProviders(<MembersTab />, { session: makeUser('owner') })
    return { user: userEvent.setup(), posts }
  }

  it('refuses an empty name in the form, and sends nothing', async () => {
    const { user, posts } = setup()
    await user.click(await screen.findByRole('button', { name: 'Add team' }))
    expect(await screen.findByText('Team name is required')).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'New team name' })).toBeInvalid()
    expect(posts).toEqual([])
  })

  it('sends the trimmed name and clears the field once the team is saved', async () => {
    const { user, posts } = setup()
    const field = await screen.findByRole('textbox', { name: 'New team name' })
    await user.type(field, '  Closers ')
    await user.click(screen.getByRole('button', { name: 'Add team' }))
    await waitFor(() => expect(posts).toEqual([{ name: 'Closers' }]))
    await waitFor(() => expect(field).toHaveValue(''))
  })
})

describe('Pipeline tab: stage names', () => {
  const STAGES = [
    { key: 'new', label: 'New', order: 0 },
    { key: 'won', label: 'Closed Won', order: 1, closes: 'won' },
    { key: 'lost', label: 'Closed Lost', order: 2, closes: 'lost' },
  ]

  function setup() {
    const patches = []
    server.use(
      http.get(`${API}/org/pipeline-stages`, () => ok(STAGES)),
      http.get(`${API}/org/email-templates`, () => ok([])),
      http.patch(`${API}/org/pipeline-stages`, async ({ request }) => {
        const body = await request.json()
        patches.push(body)
        return ok(body)
      }),
    )
    renderWithProviders(<PipelineTab />, { session: makeUser('owner') })
    return { user: userEvent.setup(), patches }
  }

  it('offers Save only once a label has changed', async () => {
    const { user } = setup()
    const field = await screen.findByRole('textbox', { name: 'Label for stage new' })
    expect(screen.queryByRole('button', { name: 'Save stage names' })).toBeNull()
    await user.type(field, ' deal')
    expect(screen.getByRole('button', { name: 'Save stage names' })).toBeInTheDocument()
  })

  it('refuses an empty label in the form, keeps the draft and sends nothing', async () => {
    const { user, patches } = setup()
    const field = await screen.findByRole('textbox', { name: 'Label for stage new' })
    await user.clear(field)
    await user.click(screen.getByRole('button', { name: 'Save stage names' }))
    expect(await screen.findByText('Stage name is required')).toBeInTheDocument()
    expect(field).toBeInvalid()
    expect(patches).toEqual([])
    expect(screen.getByRole('button', { name: 'Save stage names' })).toBeInTheDocument()
  })

  it('saves a rename, then offers Save no more', async () => {
    const { user, patches } = setup()
    const field = await screen.findByRole('textbox', { name: 'Label for stage new' })
    await user.clear(field)
    await user.type(field, 'Fresh')
    await user.click(screen.getByRole('button', { name: 'Save stage names' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual(STAGES.map((s) => (s.key === 'new' ? { ...s, label: 'Fresh' } : s)))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save stage names' })).toBeNull())
    expect(screen.getByRole('textbox', { name: 'Label for stage new' })).toHaveValue('Fresh')
  })
})
