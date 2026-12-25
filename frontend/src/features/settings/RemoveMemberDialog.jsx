// Removing a member: says how many records they own, and lets the admin choose who gets them (ADR 0040). Their records
// always move to someone who stays; the default is the person removing them.
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { Button } from '../../components/ui/Button.jsx'
import { Dialog } from '../../components/ui/Dialog.jsx'
import { fieldClasses } from '../../components/ui/field-classes.js'

const WORDS = { leads: 'lead', deals: 'deal', contacts: 'contact', companies: 'company', activities: 'task' }
const PLURAL = { leads: 'leads', deals: 'deals', contacts: 'contacts', companies: 'companies', activities: 'tasks' }

/**
 * @param {{ member: { _id: string, name: string } | null, members: { _id: string, name: string }[], currentUserId: string,
 *   isOpen: boolean, onClose: () => void, onConfirm: (reassignTo: string) => void }} props
 */
export default function RemoveMemberDialog({ member, members, currentUserId, isOpen, onClose, onConfirm }) {
  const [chosen, setChosen] = useState('')
  const { data: counts } = useQuery({
    queryKey: ['org', 'members', member?._id, 'records'],
    queryFn: async () => (await api.get(`/org/members/${member._id}/records`)).data.data,
    enabled: isOpen && Boolean(member?._id),
    staleTime: 0,
  })
  const others = members.filter((m) => m._id !== member?._id)
  const receiver = chosen && others.some((m) => m._id === chosen) ? chosen : currentUserId
  const parts = counts
    ? Object.keys(WORDS)
        .filter((key) => counts[key] > 0)
        .map((key) => `${counts[key]} ${counts[key] === 1 ? WORDS[key] : PLURAL[key]}`)
    : []
  return (
    <Dialog
      open={isOpen}
      onOpenChange={(open) => !open && onClose()}
      title="Remove this member?"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="danger"
            onClick={() => {
              onConfirm(receiver)
              onClose()
            }}
          >
            Remove
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted">{`"${member?.name}" will lose access to this organization immediately.`}</p>
      <p className="mt-3 text-sm" role="status">
        {counts
          ? parts.length
            ? `They own ${parts.join(', ')}. Choose who takes them over.`
            : 'They own no records.'
          : 'Counting their records…'}
      </p>
      <label htmlFor="reassign-to" className="mt-3 block text-sm font-medium">
        Give their records to
      </label>
      <select
        id="reassign-to"
        className={fieldClasses(false)}
        value={receiver}
        onChange={(e) => setChosen(e.target.value)}
      >
        {others.map((m) => (
          <option key={m._id} value={m._id}>
            {m._id === currentUserId ? `${m.name} (you)` : m.name}
          </option>
        ))}
      </select>
    </Dialog>
  )
}
