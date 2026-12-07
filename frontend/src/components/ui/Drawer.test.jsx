// Drawer: a dialog from the edge; named, focus trapped, Escape and Close shut it.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { Drawer } from './Drawer.jsx'

function Harness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Menu</button>
      <Drawer open={open} onOpenChange={setOpen} title="Navigation">
        <a href="/leads">Leads</a>
        <a href="/deals">Pipeline</a>
      </Drawer>
    </>
  )
}

describe('Drawer', () => {
  it('opens as a named dialog and focuses inside it', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu' }))
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    expect(drawer.contains(document.activeElement)).toBe(true)
  })

  it('traps Tab, and Escape closes it and returns focus to the button', async () => {
    render(<Harness />)
    const opener = screen.getByRole('button', { name: 'Menu' })
    await userEvent.click(opener)
    const drawer = await screen.findByRole('dialog')
    for (let i = 0; i < 6; i++) {
      await userEvent.tab()
      expect(drawer.contains(document.activeElement)).toBe(true)
    }
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(opener).toHaveFocus())
  })

  it('Close menu button closes it', async () => {
    render(<Harness />)
    await userEvent.click(screen.getByRole('button', { name: 'Menu' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Close menu' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
