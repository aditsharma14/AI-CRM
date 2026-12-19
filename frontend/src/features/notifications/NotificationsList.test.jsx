// Marking a notification read can fail: the panel says so and offers Retry, instead of closing as if it had worked.
import { QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { API, fail, ok, server } from '../../../tests/server.js'
import { queryClient } from '../../lib/queryClient.js'
import NotificationsList from './NotificationsList.jsx'

const note = { _id: 'n1', message: 'Dana moved Acme to Won', read: false, createdAt: '2026-12-01T10:00:00Z' }

function show(onClose = () => {}) {
  server.use(http.get(`${API}/notifications`, () => ok([note], { unreadCount: 1 })))
  render(
    <QueryClientProvider client={queryClient}>
      <NotificationsList onClose={onClose} />
    </QueryClientProvider>,
  )
}

describe('NotificationsList', () => {
  it('a failed mark-read stays open, says so, and Retry marks it', async () => {
    let calls = 0
    server.use(
      http.patch(`${API}/notifications/n1/read`, () => {
        calls += 1
        return calls === 1 ? fail(500, 'INTERNAL_ERROR', 'boom') : ok({})
      }),
    )
    const onClose = vi.fn()
    show(onClose)
    await userEvent.click(await screen.findByText('Dana moved Acme to Won'))
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t mark/i)
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await vi.waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(calls).toBe(2)
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a failed mark-all-read says so and Retry sends it again', async () => {
    let calls = 0
    server.use(
      http.patch(`${API}/notifications/read-all`, () => {
        calls += 1
        return calls === 1 ? fail(500, 'INTERNAL_ERROR', 'boom') : ok({})
      }),
    )
    show()
    await userEvent.click(await screen.findByRole('button', { name: /mark all read/i }))
    expect(await screen.findByRole('alert')).toHaveTextContent(/couldn.t mark/i)
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await vi.waitFor(() => expect(calls).toBe(2))
    await vi.waitFor(() => expect(screen.queryByRole('alert')).toBeNull())
  })

  it('a notification that is already read just closes the panel', async () => {
    server.use(http.get(`${API}/notifications`, () => ok([{ ...note, read: true }], { unreadCount: 0 })))
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={queryClient}>
        <NotificationsList onClose={onClose} />
      </QueryClientProvider>,
    )
    await userEvent.click(await screen.findByText('Dana moved Acme to Won'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
