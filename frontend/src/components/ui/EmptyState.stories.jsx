// EmptyState: a title alone, with a description, and with the first-record action.
import { Inbox } from 'lucide-react'

import { Button } from './Button.jsx'
import { EmptyState } from './EmptyState.jsx'

export default { title: 'ui/EmptyState' }

export const TitleOnly = () => <EmptyState title="Nothing has happened yet" />

export const WithDescription = () => (
  <EmptyState icon={Inbox} title="No notes yet" description="Notes you add to this lead show up here." />
)

export const WithAction = () => (
  <EmptyState
    icon={Inbox}
    title="No contacts yet"
    description="Create your first contact to start."
    action={<Button>Create your first contact</Button>}
  />
)
