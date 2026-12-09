// Switch: role="switch" with aria-checked. On, off, disabled.
import { useState } from 'react'

import { Switch } from './Switch.jsx'

export default { title: 'ui/Switch' }

export const States = () => {
  const [on, setOn] = useState(true)
  return (
    <div className="flex flex-col gap-3">
      <Switch label="Controlled" checked={on} onCheckedChange={setOn} />
      <Switch label="Off" checked={false} onCheckedChange={() => {}} />
      <Switch label="Disabled" checked={false} onCheckedChange={() => {}} disabled />
      <Switch label="Disabled and on" checked onCheckedChange={() => {}} disabled />
    </div>
  )
}
