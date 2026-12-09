// Checkbox: labelled, checked, disabled. The label is the touch target below md.
import { useState } from 'react'

import { Checkbox } from './Checkbox.jsx'

export default { title: 'ui/Checkbox' }

export const States = () => {
  const [checked, setChecked] = useState(true)
  return (
    <div className="flex flex-col gap-3">
      <Checkbox label="Controlled" checked={checked} onChange={(e) => setChecked(e.target.checked)} />
      <Checkbox label="Unchecked" defaultChecked={false} />
      <Checkbox label="Disabled" disabled />
      <Checkbox label="Disabled and checked" disabled defaultChecked />
    </div>
  )
}
