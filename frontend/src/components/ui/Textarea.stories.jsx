// Textarea: default, taller, invalid, disabled.
import { Textarea } from './Textarea.jsx'

export default { title: 'ui/Textarea' }

export const States = () => (
  <div className="flex max-w-sm flex-col gap-3">
    <Textarea aria-label="Note" placeholder="Add a note…" />
    <Textarea aria-label="Body" rows={6} defaultValue={'Hi there,\n\nThanks for the call.'} />
    <Textarea aria-label="Invalid" invalid defaultValue="" />
    <Textarea aria-label="Locked" disabled defaultValue="Read only" />
  </div>
)
