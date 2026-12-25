// Company list, detail modal and form.
import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { DataTable } from '../../components/DataTable.jsx'
import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { OwnerField } from '../../components/pickers.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { useSession } from '../../context/useSession.js'
import {
  useCrudQuery,
  useDebounce,
  useDisclosure,
  useMutationError,
  useOpenFromUrl,
  usePaginationState,
} from '../../hooks.js'
import { canModifyRecord } from '../../lib/constants.js'
import { changedFields } from '../../lib/editConflict.js'
import { idOf, useMemberNames } from '../../pickerData.js'
import { COMPANY_SIZES, companySchema } from '../../schemas/crm.js'
import { useEditConflict } from '../../useEditConflict.js'
import { useLinkCounts } from '../../useLinkCounts.js'
import NotesPanel from '../notes/NotesPanel.jsx'

export default function CompaniesPage() {
  const [search, setSearch] = useState('')
  const q = useDebounce(search)
  const { page, limit, setPage } = usePaginationState({ q })
  const [editing, setEditing] = useState(null)
  const edit = useEditConflict({ editing, setEditing })
  const confirmDelete = useDisclosure()
  const unlinks = useLinkCounts('companies', editing?._id, confirmDelete.isOpen)
  const { user, can } = useSession()
  const readOnly = Boolean(editing?._id) && !canModifyRecord(user, editing)

  const companies = useCrudQuery('companies')
  const { data, isLoading, isError } = companies.useList({ page, limit, q: q || undefined })
  const createCompany = companies.useCreate()
  const updateCompany = companies.useUpdate()
  const removeCompany = companies.useRemove()
  // Save fails inside the open dialog; delete closes it first, so its error shows on the page.
  const dialogError = useMutationError(createCompany, updateCompany)
  const deleteError = useMutationError(removeCompany)

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(companySchema) })

  const clearErrors = () => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
  }
  const openCreate = () => {
    clearErrors()
    reset({ name: '', domain: '', industry: '', size: '', ownerId: user?.id ?? '' })
    setEditing({})
  }
  const openEdit = (company) => {
    clearErrors()
    reset({ ...company, ownerId: idOf(company.ownerId) })
    setEditing(company)
  }
  const close = () => setEditing(null)
  useOpenFromUrl('companies', openEdit)

  const onSubmit = async (values) => {
    // An edit sends only the fields the user changed, with the updatedAt they saw: a stale save is a 409, never an overwrite.
    const changes = editing?._id ? changedFields(values, dirtyFields, editing) : values
    try {
      if (editing?._id) {
        if (Object.keys(changes).length > 0)
          await updateCompany.mutateAsync({ id: editing._id, ...changes, ifUpdatedAt: editing.updatedAt })
      } else await createCompany.mutateAsync(changes)
      close()
    } catch (err) {
      // A conflict is shown by EditConflict, any other error via dialogError; the dialog stays open with the typed text.
      edit.noteFailure(err, changes)
    }
  }

  const ownerNames = useMemberNames()
  const columns = [
    { key: 'name', header: 'Name', primary: true },
    { key: 'domain', header: 'Domain' },
    { key: 'industry', header: 'Industry' },
    { key: 'size', header: 'Size' },
    { key: 'ownerId', header: 'Owner', render: (row) => ownerNames[idOf(row.ownerId)] ?? '—' },
  ]

  return (
    <div>
      <PageHeader title="Companies" actions={<Button onClick={openCreate}>New company</Button>} />

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search companies…"
        className={`${inputClasses(false)} mb-4 sm:max-w-xs`}
      />

      {!editing && <ErrorAlert message={deleteError.message} />}

      <DataTable
        columns={columns}
        rows={data?.data ?? []}
        isLoading={isLoading}
        isError={isError}
        emptyTitle="No companies yet"
        emptyDescription="Add a company to link contacts, leads, and deals to it."
        emptyAction={<Button onClick={openCreate}>Create your first company</Button>}
        onRowClick={openEdit}
        rowActionLabel="Edit"
        meta={data?.meta}
        onPageChange={setPage}
      />

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit company' : 'New company'}
        footer={
          <>
            <Button variant="secondary" onClick={close}>
              Cancel
            </Button>
            {editing?._id && can('crm', 'delete') && (
              <Button variant="danger" onClick={confirmDelete.open}>
                Delete
              </Button>
            )}
            <Button
              type="submit"
              form="company-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the owner can edit this company' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="companies"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="company-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Name" error={errors.name}>
            <input className={inputClasses(errors.name)} {...register('name')} />
          </FormField>
          <FormField label="Domain">
            <input className={inputClasses(false)} {...register('domain')} />
          </FormField>
          <FormField label="Industry">
            <input className={inputClasses(false)} {...register('industry')} />
          </FormField>
          <FormField label="Size">
            <select className={inputClasses(false)} {...register('size')}>
              <option value="">Unspecified</option>
              {COMPANY_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s} employees
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Owner" htmlFor="company-owner">
            <OwnerField control={control} id="company-owner" />
          </FormField>
        </form>

        {editing?._id && (
          <div className="mt-6 border-t border-border pt-4">
            <h3 className="mb-2 text-sm font-semibold">Notes</h3>
            <NotesPanel entityType="company" entityId={editing._id} />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeCompany.mutate(editing._id)
          close()
        }}
        title="Delete this company?"
        description={`This will permanently remove "${editing?.name}".${unlinks}`}
        confirmLabel="Delete"
      />
    </div>
  )
}
