// Settings → Members: the invites that can still be accepted, each with a Revoke (an invite to a mistyped address would stay good for 7 days).
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { ConfirmDialog } from '../../components/Modal.jsx'
import { RowIconButton } from '../../components/RowIconButton.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Loader } from '../../components/ui/Loader.jsx'
import { useSession } from '../../context/useSession.js'
import { useDisclosure, useMutationError } from '../../hooks.js'
import { INVITES_KEY, manageableRoles } from '../../lib/constants.js'

/** Rendered only for someone who may manage members (the API answers 403 to anyone else). */
export default function PendingInvites() {
  const { user } = useSession()
  const queryClient = useQueryClient()
  const [toRevoke, setToRevoke] = useState(null)
  const confirm = useDisclosure()

  const invites = useQuery({
    queryKey: INVITES_KEY,
    queryFn: async () => (await api.get('/org/invites')).data.data,
  })
  const revoke = useMutation({
    mutationFn: (id) => api.delete(`/org/invites/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: INVITES_KEY }),
  })
  const revokeError = useMutationError(revoke)
  // Same rule as the backend's membership.js: you may revoke an invite for a role you may grant.
  const mayRevoke = (invite) => manageableRoles(user).includes(invite.role)

  return (
    <section aria-labelledby="pending-invites-heading">
      <h2 id="pending-invites-heading" className="mb-3 font-serif text-lg font-semibold">
        Pending invites
      </h2>
      <ErrorAlert message={revokeError.message} />
      {invites.isLoading ? (
        <Loader className="h-5 w-5" />
      ) : invites.isError ? (
        <ErrorAlert error={invites.error} onRetry={invites.refetch} />
      ) : invites.data.length ? (
        <ul className="flex flex-col gap-2">
          {invites.data.map((invite) => (
            <li
              key={invite.id}
              className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
            >
              <span className="min-w-0 break-all">
                {invite.email}{' '}
                <span className="text-muted">· expires {new Date(invite.expiresAt).toLocaleDateString()}</span>
              </span>
              <span className="flex shrink-0 items-center gap-3">
                <Badge variant="default">{invite.role}</Badge>
                {mayRevoke(invite) && (
                  <RowIconButton
                    onClick={() => {
                      setToRevoke(invite)
                      confirm.open()
                    }}
                    label={`Revoke invite for ${invite.email}`}
                  >
                    <Trash2 size={16} strokeWidth={1.75} />
                  </RowIconButton>
                )}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">No pending invites.</p>
      )}
      <ConfirmDialog
        isOpen={confirm.isOpen}
        onClose={confirm.close}
        onConfirm={() => revoke.mutate(toRevoke.id)}
        title="Revoke this invite?"
        description={`The link sent to ${toRevoke?.email} will stop working. You can invite them again.`}
        confirmLabel="Revoke"
      />
    </section>
  )
}
