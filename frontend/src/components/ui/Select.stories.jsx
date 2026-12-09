// Select: a native <select> (the best control on a phone): default, invalid, disabled.
import { Select } from './Select.jsx'

export default { title: 'ui/Select' }

const options = ['new', 'contacted', 'qualified'].map((v) => (
  <option key={v} value={v}>
    {v}
  </option>
))

export const States = () => (
  <div className="flex max-w-sm flex-col gap-3">
    <Select aria-label="Status">{options}</Select>
    <Select aria-label="Status (invalid)" invalid>
      {options}
    </Select>
    <Select aria-label="Status (disabled)" disabled>
      {options}
    </Select>
  </div>
)
