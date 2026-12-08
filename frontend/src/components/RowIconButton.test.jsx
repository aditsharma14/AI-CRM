// RowIconButton: named by its label, clickable, and 44 px below md (--touch-target) with the old 32 px from md up.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { RowIconButton } from './RowIconButton.jsx'

describe('RowIconButton', () => {
  it('is a button named by its label that calls onClick', async () => {
    const onClick = vi.fn()
    render(
      <RowIconButton label="Delete team Closers" onClick={onClick}>
        <svg />
      </RowIconButton>,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Delete team Closers' }))
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('is a 44 px square below md and 32 px from md up', () => {
    render(
      <RowIconButton label="Remove Ana">
        <svg />
      </RowIconButton>,
    )
    const classes = screen.getByRole('button', { name: 'Remove Ana' }).className.split(' ')
    expect(classes).toEqual(expect.arrayContaining(['h-touch', 'w-touch', 'md:h-8', 'md:w-8']))
  })
})
