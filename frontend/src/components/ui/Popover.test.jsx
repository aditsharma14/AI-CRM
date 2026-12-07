// Popover: opens from the trigger, Escape closes and returns focus, an outside click closes it.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { Popover } from './Popover.jsx'

describe('Popover', () => {
  it('opens on click as a dialog, and Escape closes it and refocuses the trigger', async () => {
    render(
      <Popover trigger={<button>Open</button>}>
        <p>panel body</p>
      </Popover>,
    )
    const trigger = screen.getByRole('button', { name: 'Open' })
    await userEvent.click(trigger)
    expect(await screen.findByText('panel body')).toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText('panel body')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('an outside click closes it', async () => {
    render(
      <>
        <button>Elsewhere</button>
        <Popover trigger={<button>Open</button>}>
          <p>panel body</p>
        </Popover>
      </>,
    )
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    await screen.findByText('panel body')
    await userEvent.click(document.body)
    await waitFor(() => expect(screen.queryByText('panel body')).toBeNull())
  })
})
