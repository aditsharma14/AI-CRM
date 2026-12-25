// Combobox: the ARIA combobox pattern. Focus stays in the input; aria-activedescendant names the highlighted option.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { Combobox } from './Combobox.jsx'

const OPTIONS = [
  { value: 'acme', label: 'Acme' },
  { value: 'globex', label: 'Globex' },
  { value: 'initech', label: 'Initech' },
]

function Harness({ initial = '' }) {
  const [value, setValue] = useState(initial)
  return (
    <>
      <Combobox aria-label="Company" options={OPTIONS} value={value} onChange={setValue} />
      <output data-testid="value">{value}</output>
    </>
  )
}

const combo = () => screen.getByRole('combobox', { name: 'Company' })
const active = () => document.getElementById(combo().getAttribute('aria-activedescendant') ?? '')

describe('Combobox', () => {
  it('opens again on a click after a choice, while the input still has focus', async () => {
    const user = userEvent.setup()
    render(<Harness />)
    await user.click(combo())
    await user.click(screen.getByRole('option', { name: 'Globex' }))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    await user.click(combo())
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })

  it('is a collapsed combobox until focused, then opens a listbox of options', async () => {
    render(<Harness />)
    expect(combo()).toHaveAttribute('aria-expanded', 'false')
    await userEvent.tab()
    expect(await screen.findByRole('listbox')).toBeInTheDocument()
    expect(combo()).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Acme', 'Globex', 'Initech'])
    expect(combo()).toHaveFocus()
  })

  it('ArrowDown and ArrowUp move aria-activedescendant (wrapping), focus stays in the input', async () => {
    render(<Harness />)
    await userEvent.tab()
    await screen.findByRole('listbox')
    expect(active()).toHaveTextContent('Acme')
    await userEvent.keyboard('{ArrowDown}')
    expect(active()).toHaveTextContent('Globex')
    await userEvent.keyboard('{ArrowUp}{ArrowUp}')
    expect(active()).toHaveTextContent('Initech')
    expect(combo()).toHaveFocus()
  })

  it('Home and End jump to the first and last option', async () => {
    render(<Harness />)
    await userEvent.tab()
    await screen.findByRole('listbox')
    await userEvent.keyboard('{End}')
    expect(active()).toHaveTextContent('Initech')
    await userEvent.keyboard('{Home}')
    expect(active()).toHaveTextContent('Acme')
  })

  it('Enter chooses the highlighted option and closes the list', async () => {
    render(<Harness />)
    await userEvent.tab()
    await screen.findByRole('listbox')
    await userEvent.keyboard('{ArrowDown}{Enter}')
    expect(screen.getByTestId('value')).toHaveTextContent('globex')
    expect(combo()).toHaveValue('Globex')
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('typing filters the options; no match says so', async () => {
    render(<Harness />)
    await userEvent.type(combo(), 'ini')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Initech'])
    await userEvent.type(combo(), 'zzz')
    expect(screen.queryByRole('option')).toBeNull()
    expect(screen.getByText('No matches')).toBeInTheDocument()
  })

  it('Escape closes the list without choosing, and restores the chosen label', async () => {
    render(<Harness initial="acme" />)
    await userEvent.tab()
    await screen.findByRole('listbox')
    await userEvent.type(combo(), 'xyz')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).toBeNull()
    expect(combo()).toHaveValue('Acme')
    expect(screen.getByTestId('value')).toHaveTextContent('acme')
  })

  it('clicking an option chooses it, and the selected option has aria-selected', async () => {
    render(<Harness initial="globex" />)
    await userEvent.tab()
    await screen.findByRole('listbox')
    expect(screen.getByRole('option', { name: 'Globex' })).toHaveAttribute('aria-selected', 'true')
    await userEvent.click(screen.getByRole('option', { name: 'Initech' }))
    expect(screen.getByTestId('value')).toHaveTextContent('initech')
  })
})
