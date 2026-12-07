// Toast: nothing without a message; a polite status when there is one; the Dismiss button and the timer both dismiss.
import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { toastRegion } from '../../../tests/toast.js'
import { Toast } from './Toast.jsx'

afterEach(() => vi.useRealTimers())

describe('Toast', () => {
  it('shows nothing without a message', async () => {
    render(<Toast message={null} onDismiss={() => {}} />)
    expect((await toastRegion()).queryByRole('button', { name: 'Dismiss' })).toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows its message in the notifications region, announced politely', async () => {
    render(<Toast message="Password changed." onDismiss={() => {}} />)
    expect(await (await toastRegion()).findByText('Password changed.')).toBeInTheDocument()
    expect(await screen.findByRole('status')).toHaveAttribute('aria-live', 'polite')
  })

  it('the Dismiss button calls onDismiss', async () => {
    const onDismiss = vi.fn()
    render(<Toast message="Saved" onDismiss={onDismiss} />)
    await userEvent.click(await (await toastRegion()).findByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalled()
  })

  it('dismisses itself after its duration', async () => {
    vi.useFakeTimers()
    const onDismiss = vi.fn()
    render(<Toast message="Saved" onDismiss={onDismiss} duration={1000} />)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200)
    })
    expect(onDismiss).toHaveBeenCalled()
  })
})
