// Dialog and the Modal/ConfirmDialog wrappers: named by its title, Escape closes, focus is trapped and restored.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'

import { Modal } from '../Modal.jsx'
import { ConfirmDialog, Dialog } from './Dialog.jsx'

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Open</button>
      <Dialog open={open} onOpenChange={setOpen} title="Edit lead" footer={<button>Save</button>}>
        <label>
          Name <input />
        </label>
      </Dialog>
      <button>Behind</button>
    </>
  )
}

describe('Dialog', () => {
  it('is a modal dialog named by its title', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    const dialog = await screen.findByRole('dialog', { name: 'Edit lead' })
    expect(dialog).toBeInTheDocument()
  })

  it('moves focus in, keeps Tab inside, closes on Escape and returns focus to the opener', async () => {
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Open' })
    await userEvent.click(opener)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)
    for (let i = 0; i < 6; i++) {
      await userEvent.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('has a Close button for the phone sheet', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Open' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('Modal (the app API)', () => {
  it('renders nothing closed, and calls onClose on Escape', async () => {
    const onClose = vi.fn()
    const { rerender } = render(<Modal isOpen={false} onClose={onClose} title="T" />)
    expect(screen.queryByRole('dialog')).toBeNull()
    rerender(<Modal isOpen onClose={onClose} title="T" />)
    expect(await screen.findByRole('dialog', { name: 'T' })).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalled()
  })
})

describe('ConfirmDialog', () => {
  it('Confirm runs onConfirm then closes; Cancel only closes', async () => {
    const onConfirm = vi.fn()
    const onClose = vi.fn()
    render(
      <ConfirmDialog isOpen onClose={onClose} onConfirm={onConfirm} title="Delete this lead?" confirmLabel="Delete" />,
    )
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }))
    expect(onConfirm).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalledTimes(1)
    await userEvent.click(screen.getByRole('button', { name: 'Delete' }))
    expect(onConfirm).toHaveBeenCalledOnce()
    expect(onClose).toHaveBeenCalledTimes(2)
  })
})
