// DropdownMenu: opens from the keyboard, arrow keys move, Enter chooses, Escape closes and refocuses the trigger.
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { DropdownMenu } from './DropdownMenu.jsx'

function setup() {
  const onEdit = vi.fn()
  const onDelete = vi.fn()
  render(
    <DropdownMenu
      trigger={<button>Actions</button>}
      items={[
        { type: 'label', label: 'Ada Lovelace', description: 'ada@acme.test' },
        { label: 'Edit', onSelect: onEdit },
        { type: 'separator' },
        { label: 'Delete', onSelect: onDelete, danger: true },
      ]}
    />,
  )
  return { onEdit, onDelete }
}

describe('DropdownMenu', () => {
  it('opens with Enter on the trigger and exposes role=menu with menuitems', async () => {
    setup()
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    expect(await screen.findByRole('menu')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Edit', 'Delete'])
    // While a modal menu is open the rest of the page is aria-hidden, the trigger included.
    expect(screen.getByRole('button', { name: 'Actions', hidden: true })).toHaveAttribute('aria-expanded', 'true')
  })

  it('moves with the arrow keys and chooses with Enter', async () => {
    const { onEdit, onDelete } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Actions' }))
    await screen.findByRole('menu')
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{Enter}')
    expect(onDelete).toHaveBeenCalledOnce()
    expect(onEdit).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('Escape closes it and returns focus to the trigger', async () => {
    setup()
    const trigger = screen.getByRole('button', { name: 'Actions' })
    await userEvent.click(trigger)
    await screen.findByRole('menu')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
  })
})
