// Button: variants render, loading blocks clicks and announces busy, an icon-only button must be named.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { takeA11yErrors } from '../../../tests/a11y.js'
import { Button } from './Button.jsx'

describe('Button', () => {
  it('is type=button by default and runs onClick', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>Save</Button>)
    const button = screen.getByRole('button', { name: 'Save' })
    expect(button).toHaveAttribute('type', 'button')
    await userEvent.click(button)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('activates with Enter and Space from the keyboard', async () => {
    const onClick = vi.fn()
    render(<Button onClick={onClick}>Go</Button>)
    await userEvent.tab()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard(' ')
    expect(onClick).toHaveBeenCalledTimes(2)
  })

  it('loading disables it, sets aria-busy and keeps the label', async () => {
    const onClick = vi.fn()
    render(
      <Button loading onClick={onClick}>
        Saving
      </Button>,
    )
    const button = screen.getByRole('button', { name: /Saving/ })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('an icon-only button with an aria-label is named by it', () => {
    render(
      <Button iconOnly aria-label="Delete lead">
        <svg />
      </Button>,
    )
    expect(screen.getByRole('button', { name: 'Delete lead' })).toBeInTheDocument()
    expect(takeA11yErrors()).toEqual([])
  })

  it('an icon-only button without a name reports it (console.error), and still renders', () => {
    render(
      <Button iconOnly>
        <svg />
      </Button>,
    )
    expect(screen.getByRole('button')).toBeInTheDocument()
    expect(takeA11yErrors()).toEqual(['[a11y] Button: an icon-only button needs an aria-label.'])
  })

  it('applies the danger variant', () => {
    render(<Button variant="danger">Delete</Button>)
    expect(screen.getByRole('button')).toHaveClass('bg-danger')
  })
})
