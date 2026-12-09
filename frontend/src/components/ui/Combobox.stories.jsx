// Combobox: a filterable listbox on a popover (arrows, Home/End, Enter, Escape). Empty, chosen and invalid.
import { useState } from 'react'

import { Combobox } from './Combobox.jsx'

export default { title: 'ui/Combobox' }

const OPTIONS = [
  { value: 'a', label: 'Kaveri Office Solutions' },
  { value: 'b', label: 'Tapti Logistics' },
  { value: 'c', label: 'Shivneri Schools' },
  { value: 'd', label: 'Narmada Auto Components' },
]

export const Empty = () => {
  const [value, setValue] = useState('')
  return (
    <div className="max-w-xs">
      <Combobox aria-label="Company" options={OPTIONS} value={value} onChange={setValue} placeholder="Pick a company" />
    </div>
  )
}

export const Chosen = () => {
  const [value, setValue] = useState('b')
  return (
    <div className="max-w-xs">
      <Combobox aria-label="Company" options={OPTIONS} value={value} onChange={setValue} />
    </div>
  )
}

export const Invalid = () => (
  <div className="max-w-xs">
    <Combobox aria-label="Company" options={OPTIONS} value="" onChange={() => {}} invalid placeholder="Required" />
  </div>
)

export const NoOptions = () => (
  <div className="max-w-xs">
    <Combobox aria-label="Company" options={[]} value="" onChange={() => {}} emptyText="No companies yet" />
  </div>
)
