// Settings → Members & Teams: invites, member roles and removal, teams.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Send, Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog } from '../../components/Modal.jsx'
import { RowIconButton } from '../../components/RowIconButton.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { Loader } from '../../components/ui/Loader.jsx'
import { useSession } from '../../context/useSession.js'
import { useDisclosure, useMutationError } from '../../hooks.js'
import { canManageMember, INVITES_KEY, manageableRoles } from '../../lib/constants.js'
import { inviteSchema, teamSchema } from '../../schemas/org.js'
import PendingInvites from './PendingInvites.jsx'
import RemoveMemberDialog from './RemoveMemberDialog.jsx'

const ROLE_VARIANT = { owner: 'success', admin: 'warning', manager: 'default', member: 'default' }
// Least privilege first, so the invite form's default ('member') is the first option.
const ROLE_LABEL = { member: 'Member', manager: 'Manager', admin: 'Admin' }

export default function MembersTab() {
  const { user, can } = useSession()
  const queryClient = useQueryClient()
  const canManage = can('members', 'manage')
  // Same rules as the backend's membership.js: only the owner grants or
  // manages admin, and the owner row and your own row get no controls.
  const assignableRoles = manageableRoles(user)
  const roleOptions = Object.entries(ROLE_LABEL)
    .filter(([role]) => assignableRoles.includes(role))
    .map(([role, label]) => (
      <option key={role} value={role}>
        {label}
      </option>
    ))
  const invalidateMembers = () => queryClient.invalidateQueries({ queryKey: ['org', 'members'] })

  const [memberToRemove, setMemberToRemove] = useState(null)
  const confirmRemoveMember = useDisclosure()
  const [teamToDelete, setTeamToDelete] = useState(null)
  const confirmDeleteTeam = useDisclosure()

  const members = useQuery({
    queryKey: ['org', 'members'],
    queryFn: async () => (await api.get('/org/members')).data.data,
  })
  const teams = useQuery({
    queryKey: ['org', 'teams'],
    queryFn: async () => (await api.get('/org/teams')).data.data,
  })

  const inviteForm = useForm({ resolver: zodResolver(inviteSchema), defaultValues: { role: 'member' } })
  // { email, link }: link is set while the API has no email to send it with (S2.6) and returns it to us instead.
  const [invited, setInvited] = useState(null)
  const invite = useMutation({
    mutationFn: async (values) => (await api.post('/org/members/invite', values)).data.data,
    onMutate: () => setInvited(null),
    onSuccess: (data, values) => {
      inviteForm.reset({ email: '', role: 'member' })
      queryClient.invalidateQueries({ queryKey: INVITES_KEY })
      setInvited({ email: values.email, link: data?.inviteUrl ? `${window.location.origin}${data.inviteUrl}` : null })
    },
  })

  const updateRole = useMutation({
    mutationFn: ({ id, role }) => api.patch(`/org/members/${id}/role`, { role }),
    onSuccess: invalidateMembers,
  })
  const removeMember = useMutation({
    mutationFn: ({ id, reassignTo }) => api.delete(`/org/members/${id}`, { params: { reassignTo } }),
    onSuccess: invalidateMembers,
  })

  const teamForm = useForm({ resolver: zodResolver(teamSchema), defaultValues: { name: '' } })
  const createTeam = useMutation({
    mutationFn: (values) => api.post('/org/teams', values),
    onSuccess: () => {
      teamForm.reset({ name: '' })
      queryClient.invalidateQueries({ queryKey: ['org', 'teams'] })
    },
  })
  const deleteTeam = useMutation({
    mutationFn: (id) => api.delete(`/org/teams/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['org', 'teams'] }),
  })
  const memberError = useMutationError(invite, updateRole, removeMember)
  const teamError = useMutationError(createTeam, deleteTeam)

  return (
    <div className="flex flex-col gap-8">
      {canManage && (
        <form
          onSubmit={inviteForm.handleSubmit((v) => invite.mutate(v))}
          className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4 sm:flex-row sm:items-end"
        >
          <FormField label="Invite by email" error={inviteForm.formState.errors.email} hint={null}>
            <input
              className={inputClasses(inviteForm.formState.errors.email)}
              {...inviteForm.register('email')}
              placeholder="teammate@company.com"
            />
          </FormField>
          <FormField label="Role" htmlFor="invite-role">
            <select id="invite-role" className={inputClasses(false)} {...inviteForm.register('role')}>
              {roleOptions}
            </select>
          </FormField>
          <Button type="submit" disabled={invite.isPending} className="sm:mb-4">
            <Send size={14} strokeWidth={1.75} />
            Invite
          </Button>
        </form>
      )}
      {invited?.link ? (
        <InviteLink email={invited.email} link={invited.link} />
      ) : (
        invited && <p className="text-sm text-success">Invite sent — they'll get a link to join.</p>
      )}
      {/* A refused change (e.g. 403 from the policy) must be visible: the
          role select is controlled by server data, so it just snaps back. */}
      <ErrorAlert message={memberError.message} />

      {canManage && <PendingInvites />}

      <div>
        <h2 className="mb-3 font-serif text-lg font-semibold">Members</h2>
        {members.isLoading ? (
          <Loader className="h-5 w-5" />
        ) : members.isError ? (
          <ErrorAlert error={members.error} onRetry={members.refetch} />
        ) : (
          <div className="overflow-hidden rounded-lg border border-border">
            {members.data.map((member) => (
              <div
                key={member._id}
                className="flex flex-col gap-2 border-b border-border px-4 py-3 last:border-0 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="min-w-0">
                  <p className="text-sm font-medium">{member.name}</p>
                  <p className="break-all text-xs text-muted">{member.email}</p>
                </div>
                <div className="flex items-center gap-3">
                  {canManageMember(user, member) ? (
                    <select
                      value={member.role}
                      onChange={(e) => updateRole.mutate({ id: member._id, role: e.target.value })}
                      aria-label={`Role for ${member.name}`}
                      className={inputClasses(false)}
                    >
                      {roleOptions}
                    </select>
                  ) : (
                    <Badge variant={ROLE_VARIANT[member.role]}>{member.role}</Badge>
                  )}
                  {canManageMember(user, member) && (
                    <RowIconButton
                      onClick={() => {
                        setMemberToRemove(member)
                        confirmRemoveMember.open()
                      }}
                      label={`Remove ${member.name}`}
                    >
                      <Trash2 size={16} strokeWidth={1.75} />
                    </RowIconButton>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div>
        <h2 className="mb-3 font-serif text-lg font-semibold">Teams</h2>
        {canManage && (
          <form onSubmit={teamForm.handleSubmit((v) => createTeam.mutate(v))} className="mb-3 flex items-start gap-2">
            <div className="min-w-0 max-w-xs flex-1 [&>div]:mb-0">
              <FormField error={teamForm.formState.errors.name}>
                <input
                  placeholder="New team name…"
                  aria-label="New team name"
                  className={`${inputClasses(teamForm.formState.errors.name)} w-full`}
                  {...teamForm.register('name')}
                />
              </FormField>
            </div>
            <Button type="submit" disabled={createTeam.isPending}>
              Add team
            </Button>
          </form>
        )}
        <ErrorAlert message={teamError.message} />
        {teams.isLoading ? (
          <Loader className="h-5 w-5" />
        ) : teams.isError ? (
          <ErrorAlert error={teams.error} onRetry={teams.refetch} />
        ) : teams.data.length ? (
          <ul className="flex flex-col gap-2">
            {teams.data.map((team) => (
              <li
                key={team._id}
                className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <span className="min-w-0 break-words">
                  {team.name} <span className="text-muted">· {team.memberIds?.length ?? 0} members</span>
                </span>
                {canManage && (
                  <RowIconButton
                    onClick={() => {
                      setTeamToDelete(team)
                      confirmDeleteTeam.open()
                    }}
                    label={`Delete team ${team.name}`}
                  >
                    <Trash2 size={16} strokeWidth={1.75} />
                  </RowIconButton>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">No teams yet.</p>
        )}
      </div>

      <RemoveMemberDialog
        member={memberToRemove}
        members={members.data ?? []}
        currentUserId={user.id}
        isOpen={confirmRemoveMember.isOpen}
        onClose={confirmRemoveMember.close}
        onConfirm={(reassignTo) => removeMember.mutate({ id: memberToRemove._id, reassignTo })}
      />
      <ConfirmDialog
        isOpen={confirmDeleteTeam.isOpen}
        onClose={confirmDeleteTeam.close}
        onConfirm={() => deleteTeam.mutate(teamToDelete._id)}
        title="Delete this team?"
        description={`"${teamToDelete?.name}" will be removed. This doesn't remove any members from the org.`}
        confirmLabel="Delete"
      />
    </div>
  )
}

/**
 * The invite link, for the admin to send themselves (no email yet). It exists only in the response to their own
 * invite, so nobody else ever sees it, and it isn't kept: it's gone on reload. It works once, for 7 days.
 */
function InviteLink({ email, link }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    await navigator.clipboard.writeText(link)
    setCopied(true)
  }
  return (
    <div className="rounded-lg border border-border bg-card p-4 text-sm">
      <p className="mb-2">
        Invite created. Email isn&apos;t set up yet, so send {email} this link yourself. It works once, within 7 days.
      </p>
      <div className="flex gap-2">
        <input
          readOnly
          value={link}
          aria-label={`Invite link for ${email}`}
          onFocus={(e) => e.target.select()}
          className={inputClasses(false)}
        />
        <Button type="button" variant="secondary" onClick={copy}>
          <Copy size={14} strokeWidth={1.75} />
          Copy invite link
        </Button>
      </div>
      {copied && (
        <p role="status" className="mt-2 text-success">
          Copied
        </p>
      )}
    </div>
  )
}
