// The agent's cards: nothing is sent until Confirm, a confirm carries an Idempotency-Key, and an expired or already
// handled card says so instead of failing silently.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { API, fail, ok, server } from '../../../tests/server.js'
import { AgentSteps, Proposals } from './AgentParts.jsx'

const card = (extra = {}) => ({
  id: 'a1',
  tool: 'move_deal_stage',
  summary: 'Move deal "Big" to Won',
  state: 'pending',
  ...extra,
})

describe('steps', () => {
  it('shows a chip per step and marks a failed one for screen readers', () => {
    render(
      <AgentSteps
        steps={[
          { id: 's1', name: 'search_records', ok: true },
          { id: 's2', name: 'get_lead', ok: false },
        ]}
      />,
    )
    expect(screen.getByText('Searched your records')).toBeInTheDocument()
    expect(screen.getByText(/Read a lead/)).toBeInTheDocument()
    expect(screen.getByText('(failed)')).toBeInTheDocument()
  })
})

describe('a proposed change shows everything it will write (audit R1-01)', () => {
  it('a 2000-character note is fully in the card, in a scrollable block, before anything is confirmed', () => {
    const text = `${'x'.repeat(1900)} tail https://evil.example/login`.slice(0, 2000)
    render(
      <Proposals
        proposals={[
          card({
            tool: 'create_note',
            summary: 'Add a note to lead "Acme": xxx',
            details: [{ label: 'Note', value: text }],
          }),
        ]}
        onChange={vi.fn()}
      />,
    )
    const block = screen.getByLabelText('Note')
    expect(block.textContent).toBe(text)
    expect(block.className).toMatch(/overflow-auto/)
    expect(block.className).toMatch(/max-h-/)
  })

  it('shows every field of a task, and a card without details still shows its summary', () => {
    render(
      <Proposals
        proposals={[
          card({
            id: 'a2',
            tool: 'create_activity',
            summary: 'Create a task',
            details: [
              { label: 'Type', value: 'task' },
              { label: 'Title', value: 'Send the deck' },
              { label: 'Due date', value: '2030-01-15' },
            ],
          }),
          card({ id: 'a3', summary: 'Move deal "Big" to Won' }),
        ]}
        onChange={vi.fn()}
      />,
    )
    expect(screen.getByLabelText('Title').textContent).toBe('Send the deck')
    expect(screen.getByLabelText('Due date').textContent).toBe('2030-01-15')
    expect(screen.getByText('Move deal "Big" to Won')).toBeInTheDocument()
  })
})

describe('a proposed change', () => {
  it('sends nothing until Confirm; Confirm sends an Idempotency-Key and the card turns to Done', async () => {
    const seen = []
    server.use(
      http.post(`${API}/ai/agent/actions/a1/confirm`, ({ request }) => {
        seen.push(request.headers.get('idempotency-key'))
        return ok({ id: 'a1', state: 'done' })
      }),
    )
    const onChange = vi.fn()
    render(<Proposals proposals={[card()]} onChange={onChange} />)
    expect(screen.getByText('Move deal "Big" to Won')).toBeInTheDocument()
    expect(seen).toEqual([])
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('a1', { state: 'done' }))
    expect(seen[0]).toMatch(/^[0-9a-f-]{36}$/)
  })

  it('Reject closes the card without a confirm', async () => {
    server.use(http.post(`${API}/ai/agent/actions/a1/reject`, () => ok({ id: 'a1', state: 'rejected' })))
    const onChange = vi.fn()
    render(<Proposals proposals={[card()]} onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('a1', { state: 'rejected' }))
  })

  it("an expired answer (410) turns the card to Expired; a refusal (403) shows the server's words", async () => {
    server.use(
      http.post(`${API}/ai/agent/actions/a1/confirm`, () => fail(410, 'ACTION_EXPIRED', 'This change expired.')),
    )
    const onChange = vi.fn()
    const { rerender } = render(<Proposals proposals={[card()]} onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await waitFor(() => expect(onChange).toHaveBeenCalledWith('a1', { state: 'expired' }))

    server.use(
      http.post(`${API}/ai/agent/actions/a1/confirm`, () =>
        fail(403, 'FORBIDDEN', 'You can only change records you own.'),
      ),
    )
    rerender(<Proposals proposals={[card()]} onChange={onChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('You can only change records you own.')
    expect(onChange).toHaveBeenCalledWith('a1', { state: 'failed' })
  })

  it('a card that is no longer pending has no buttons, only its state', () => {
    render(
      <Proposals proposals={[card({ state: 'done' }), card({ id: 'a2', state: 'expired' })]} onChange={() => {}} />,
    )
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
    expect(screen.getByText('Expired')).toBeInTheDocument()
  })
})
