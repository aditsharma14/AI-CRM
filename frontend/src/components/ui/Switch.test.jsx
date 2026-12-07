// Switch: role=switch with aria-checked, toggled by click, Space and Enter; needs a name.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { takeA11yErrors } from '../../../tests/a11y.js'
import { Switch } from './Switch.jsx'

function Harness(props) {
  const [on, setOn] = useState(false)
  return <Switch checked={on} onCheckedChange={setOn} {...props} />
}

describe('Switch', () => {
  it('exposes role=switch and aria-checked, named by its label', async () => {
    render(<Harness label="Email alerts" />)
    const toggle = screen.getByRole('switch', { name: 'Email alerts' })
    expect(toggle).toHaveAttribute('aria-checked', 'false')
    await userEvent.click(toggle)
    expect(toggle).toHaveAttribute('aria-checked', 'true')
  })

  it('toggles with Space and with Enter', async () => {
    render(<Harness aria-label="Dark" />)
    const toggle = screen.getByRole('switch', { name: 'Dark' })
    await userEvent.tab()
    await userEvent.keyboard(' ')
    expect(toggle).toHaveAttribute('aria-checked', 'true')
    await userEvent.keyboard('{Enter}')
    expect(toggle).toHaveAttribute('aria-checked', 'false')
  })

  it('does not toggle when disabled', async () => {
    render(<Harness label="Locked" disabled />)
    await userEvent.click(screen.getByRole('switch', { name: 'Locked' }))
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'false')
  })

  it('reports a switch with no name', () => {
    render(<Harness />)
    expect(takeA11yErrors()).toEqual(['[a11y] Switch: needs a label or aria-label.'])
  })
})
