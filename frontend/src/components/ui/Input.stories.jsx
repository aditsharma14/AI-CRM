// Input: default, invalid, disabled, with a placeholder and a value. 44 px tall below md.
import { Input } from './Input.jsx'

export default { title: 'ui/Input' }

export const States = () => (
  <div className="flex max-w-sm flex-col gap-3">
    <Input aria-label="Name" placeholder="Name" />
    <Input aria-label="Email" defaultValue="asha@example.com" />
    <Input aria-label="Phone" invalid defaultValue="12" />
    <Input aria-label="Locked" disabled defaultValue="Read only" />
  </div>
)
