// Input, Textarea, Select, Checkbox: the native control with the shared look, and aria-invalid from `invalid`.
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { Checkbox } from './Checkbox.jsx'
import { Input } from './Input.jsx'
import { Select } from './Select.jsx'
import { Textarea } from './Textarea.jsx'

describe('Input and Textarea', () => {
  it('Input is a labelled textbox, typed into with the keyboard', async () => {
    render(
      <>
        <label htmlFor="n">Name</label>
        <Input id="n" />
      </>,
    )
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Ada')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Ada')
  })

  it('invalid sets aria-invalid on both', () => {
    render(
      <>
        <Input aria-label="a" invalid />
        <Textarea aria-label="b" invalid />
        <Input aria-label="c" />
      </>,
    )
    expect(screen.getByLabelText('a')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('b')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('c')).not.toHaveAttribute('aria-invalid')
  })
})

describe('Select', () => {
  it('is a native combobox changed with the keyboard', async () => {
    render(
      <Select aria-label="Stage" defaultValue="a">
        <option value="a">Alpha</option>
        <option value="b">Beta</option>
      </Select>,
    )
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Stage' }), 'b')
    expect(screen.getByRole('combobox', { name: 'Stage' })).toHaveValue('b')
  })
})

describe('Checkbox', () => {
  it('is named by its label and toggled by Space and by clicking the label', async () => {
    function Harness() {
      const [on, setOn] = useState(false)
      return <Checkbox label="Remember me" checked={on} onChange={(e) => setOn(e.target.checked)} />
    }
    render(<Harness />)
    const box = screen.getByRole('checkbox', { name: 'Remember me' })
    await userEvent.tab()
    await userEvent.keyboard(' ')
    expect(box).toBeChecked()
    await userEvent.click(screen.getByText('Remember me'))
    expect(box).not.toBeChecked()
  })
})
