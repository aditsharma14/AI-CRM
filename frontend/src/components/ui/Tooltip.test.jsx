// Tooltip: shows on keyboard focus (not only hover), links to its trigger by aria-describedby, Escape hides it.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'

import { Tooltip } from './Tooltip.jsx'

describe('Tooltip', () => {
  it('appears on focus as role=tooltip and describes the trigger', async () => {
    render(
      <Tooltip content="Delete lead">
        <button aria-label="Delete">x</button>
      </Tooltip>,
    )
    expect(screen.queryByRole('tooltip')).toBeNull()
    await userEvent.tab()
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Delete lead')
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveAttribute('aria-describedby')
  })

  it('Escape hides it', async () => {
    render(
      <Tooltip content="Hint">
        <button>Help</button>
      </Tooltip>,
    )
    await userEvent.tab()
    await screen.findByRole('tooltip')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('tooltip')).toBeNull()
  })
})
