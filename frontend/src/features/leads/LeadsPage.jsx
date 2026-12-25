// Lead list, filters, detail modal and form, convert-to-deal.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import { useForm } from 'react-hook-form'
import { Link, useNavigate } from 'react-router-dom'

import { convertLead } from '../../api/mutations.js'
import { DataTable } from '../../components/DataTable.jsx'
import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { OwnerField, RecordField } from '../../components/pickers.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { useSession } from '../../context/useSession.js'
import { useCrudQuery, useCursorPagination, useDebounce, useDisclosure, useMutationError } from '../../hooks.js'
import { canModifyRecord, LEAD_STATUSES, WRITABLE_LEAD_STATUSES } from '../../lib/constants.js'
import { changedFields } from '../../lib/editConflict.js'
import { formatDate } from '../../lib/utils.js'
import { idOf, useMemberNames } from '../../pickerData.js'
import { leadSchema } from '../../schemas/leads.js'
import { useEditConflict } from '../../useEditConflict.js'
import NotesPanel from '../notes/NotesPanel.jsx'
import { ScoreChip } from './ScoreChip.jsx'

const STATUS_VARIANT = {
  new: 'default',
  contacted: 'warning',
  qualified: 'success',
  unqualified: 'danger',
  converted: 'success',
}

function useConvertLead() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: convertLead,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['leads'] })
      queryClient.invalidateQueries({ queryKey: ['deals'] })
    },
  })
}

export default function LeadsPage() {
  const navigate = useNavigate()
  const [search, setSearch] = useState('')
  const q = useDebounce(search)
  const [statusFilter, setStatusFilter] = useState('')
  // A new search or status starts again at page 1 (and drops the old cursors: the API refuses them).
  const pager = useCursorPagination({ q, statusFilter })
  const [editing, setEditing] = useState(null) // null = closed, {} = new, {...} = editing
  const edit = useEditConflict({ editing, setEditing })
  const confirmDelete = useDisclosure()
  const { user, can } = useSession()
  const ownerNames = useMemberNames()
  // Members can open anyone's lead but only change their own.
  const readOnly = Boolean(editing?._id) && !canModifyRecord(user, editing)

  const leads = useCrudQuery('leads')
  const { data, isLoading, isError } = leads.useList({
    cursor: pager.cursor,
    limit: pager.limit,
    q: q || undefined,
    status: statusFilter || undefined,
  })
  const createLead = leads.useCreate()
  const updateLead = leads.useUpdate()
  const removeLead = leads.useRemove()
  const convertLead = useConvertLead()
  // Save and convert fail inside the open dialog; delete closes it first, so
  // its error shows on the page instead.
  const dialogError = useMutationError(createLead, updateLead, convertLead)
  const deleteError = useMutationError(removeLead)

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(leadSchema) })

  const openCreate = () => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
    reset({ name: '', email: '', phone: '', source: '', ownerId: user?.id ?? '', companyId: '' })
    setEditing({})
  }
  const openEdit = (lead) => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
    // A converted lead keeps its status: the API refuses "converted" as a write, so the form carries none.
    reset({
      ...lead,
      ownerId: idOf(lead.ownerId),
      companyId: idOf(lead.companyId),
      status: lead.status === 'converted' ? undefined : lead.status,
    })
    setEditing(lead)
  }
  const close = () => setEditing(null)

  const onSubmit = async (values) => {
    // An edit sends only the fields the user changed, with the updatedAt they saw: a stale save is a 409, never an overwrite.
    const changes = editing?._id ? changedFields(values, dirtyFields, editing) : values
    try {
      if (editing?._id) {
        if (Object.keys(changes).length > 0)
          await updateLead.mutateAsync({ id: editing._id, ...changes, ifUpdatedAt: editing.updatedAt })
      } else await createLead.mutateAsync(changes)
      close()
    } catch (err) {
      // A conflict is shown by EditConflict, any other error via dialogError; the dialog stays open with the typed text.
      edit.noteFailure(err, changes)
    }
  }

  const columns = [
    {
      key: 'name',
      header: 'Name',
      primary: true,
      // The name opens the lead's page; the rest of the row still opens the edit dialog.
      render: (row) => (
        <Link to={`/leads/${row._id}`} onClick={(e) => e.stopPropagation()} className="font-medium hover:underline">
          {row.name}
        </Link>
      ),
    },
    { key: 'email', header: 'Email' },
    {
      key: 'status',
      header: 'Status',
      render: (row) => <Badge variant={STATUS_VARIANT[row.status]}>{row.status}</Badge>,
    },
    { key: 'score', header: 'Win chance', render: (row) => <ScoreChip prediction={row.prediction} /> },
    { key: 'ownerId', header: 'Owner', render: (row) => ownerNames[idOf(row.ownerId)] ?? '—' },
    { key: 'createdAt', header: 'Created', render: (row) => formatDate(row.createdAt) },
  ]

  return (
    <div>
      <PageHeader title="Leads" actions={<Button onClick={openCreate}>New lead</Button>} />

      <div className="mb-4 flex flex-col gap-2 sm:flex-row">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search leads…"
          className={`${inputClasses(false)} sm:max-w-xs`}
        />
        <select
          aria-label="Filter by status"
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className={`${inputClasses(false)} sm:max-w-[160px]`}
        >
          <option value="">All statuses</option>
          {LEAD_STATUSES.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {!editing && <ErrorAlert message={deleteError.message} />}

      <DataTable
        columns={columns}
        rows={data?.data ?? []}
        isLoading={isLoading}
        isError={isError}
        emptyTitle="No leads yet"
        emptyDescription="Create your first lead to start filling the pipeline."
        emptyAction={<Button onClick={openCreate}>Create your first lead</Button>}
        onRowClick={openEdit}
        rowActions={(row) => [
          { label: 'Open lead page', onSelect: () => navigate(`/leads/${row._id}`) },
          { label: 'Edit', onSelect: () => openEdit(row) },
        ]}
        cursorPager={
          data?.meta && {
            ...pager,
            hasMore: data.meta.hasMore,
            onNext: () => pager.next(data.meta.nextCursor),
            onPrev: pager.prev,
          }
        }
      />

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit lead' : 'New lead'}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            {editing?._id && editing.status !== 'converted' && !readOnly && (
              <Button
                variant="secondary"
                disabled={convertLead.isPending}
                onClick={() => convertLead.mutate(editing._id, { onSuccess: close })}
              >
                Convert to deal
              </Button>
            )}
            {editing?._id && can('crm', 'delete') && (
              <Button variant="danger" onClick={confirmDelete.open}>
                Delete
              </Button>
            )}
            <Button
              type="submit"
              form="lead-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the owner can edit this lead' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="leads"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="lead-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Name" htmlFor="lead-name" error={errors.name}>
            <input id="lead-name" className={inputClasses(errors.name)} {...register('name')} />
          </FormField>
          <FormField label="Email" htmlFor="lead-email" error={errors.email}>
            <input id="lead-email" className={inputClasses(errors.email)} {...register('email')} />
          </FormField>
          <FormField label="Phone" htmlFor="lead-phone">
            <input id="lead-phone" className={inputClasses(false)} {...register('phone')} />
          </FormField>
          <FormField label="Source" htmlFor="lead-source">
            <input id="lead-source" className={inputClasses(false)} {...register('source')} />
          </FormField>
          <FormField label="Company" htmlFor="lead-company">
            <RecordField control={control} id="lead-company" label="Company" selectedLabel={editing?.companyId?.name} />
          </FormField>
          <FormField label="Owner" htmlFor="lead-owner">
            <OwnerField control={control} id="lead-owner" />
          </FormField>
          {editing?._id && editing.status !== 'converted' && (
            <FormField label="Status" htmlFor="lead-status">
              <select id="lead-status" className={inputClasses(false)} {...register('status')}>
                {WRITABLE_LEAD_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </FormField>
          )}
        </form>

        {editing?._id && (
          <div className="mt-6 border-t border-border pt-4">
            <h3 className="mb-2 text-sm font-semibold">Notes</h3>
            <NotesPanel entityType="lead" entityId={editing._id} />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeLead.mutate(editing._id)
          close()
        }}
        title="Delete this lead?"
        description={`This will permanently remove "${editing?.name}".`}
        confirmLabel="Delete"
      />
    </div>
  )
}
