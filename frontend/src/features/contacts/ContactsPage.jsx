// Contact list, detail modal and form.
import { zodResolver } from '@hookform/resolvers/zod'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { DataTable } from '../../components/DataTable.jsx'
import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { OwnerField, RecordField } from '../../components/pickers.jsx'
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
import { contactSchema } from '../../schemas/crm.js'
import { useEditConflict } from '../../useEditConflict.js'
import { useLinkCounts } from '../../useLinkCounts.js'
import NotesPanel from '../notes/NotesPanel.jsx'

export default function ContactsPage() {
  const [search, setSearch] = useState('')
  const q = useDebounce(search)
  const { page, limit, setPage } = usePaginationState({ q })
  const [editing, setEditing] = useState(null)
  const edit = useEditConflict({ editing, setEditing })
  const confirmDelete = useDisclosure()
  const unlinks = useLinkCounts('contacts', editing?._id, confirmDelete.isOpen)
  const { user, can } = useSession()
  const readOnly = Boolean(editing?._id) && !canModifyRecord(user, editing)

  const contacts = useCrudQuery('contacts')
  const { data, isLoading, isError } = contacts.useList({ page, limit, q: q || undefined })
  const createContact = contacts.useCreate()
  const updateContact = contacts.useUpdate()
  const removeContact = contacts.useRemove()
  // Save fails inside the open dialog; delete closes it first, so its error shows on the page.
  const dialogError = useMutationError(createContact, updateContact)
  const deleteError = useMutationError(removeContact)

  const ownerNames = useMemberNames()

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(contactSchema) })

  const clearErrors = () => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
  }
  const openCreate = () => {
    clearErrors()
    reset({ name: '', email: '', phone: '', title: '', companyId: '', ownerId: user?.id ?? '' })
    setEditing({})
  }
  const openEdit = (contact) => {
    clearErrors()
    reset({ ...contact, companyId: idOf(contact.companyId), ownerId: idOf(contact.ownerId) })
    setEditing(contact)
  }
  const close = () => setEditing(null)
  useOpenFromUrl('contacts', openEdit)

  const onSubmit = async (values) => {
    // An edit sends only the fields the user changed, with the updatedAt they saw: a stale save is a 409, never an overwrite.
    const changes = editing?._id ? changedFields(values, dirtyFields, editing) : values
    try {
      if (editing?._id) {
        if (Object.keys(changes).length > 0)
          await updateContact.mutateAsync({ id: editing._id, ...changes, ifUpdatedAt: editing.updatedAt })
      } else await createContact.mutateAsync(changes)
      close()
    } catch (err) {
      // A conflict is shown by EditConflict, any other error via dialogError; the dialog stays open with the typed text.
      edit.noteFailure(err, changes)
    }
  }

  const columns = [
    { key: 'name', header: 'Name', primary: true },
    { key: 'email', header: 'Email' },
    { key: 'title', header: 'Title' },
    { key: 'company', header: 'Company', render: (row) => row.companyId?.name ?? '—' },
    { key: 'ownerId', header: 'Owner', render: (row) => ownerNames[idOf(row.ownerId)] ?? '—' },
  ]

  return (
    <div>
      <PageHeader title="Contacts" actions={<Button onClick={openCreate}>New contact</Button>} />

      <input
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        placeholder="Search contacts…"
        className={`${inputClasses(false)} mb-4 sm:max-w-xs`}
      />

      {!editing && <ErrorAlert message={deleteError.message} />}

      <DataTable
        columns={columns}
        rows={data?.data ?? []}
        isLoading={isLoading}
        isError={isError}
        emptyTitle="No contacts yet"
        emptyDescription="Add a contact to start tracking relationships."
        emptyAction={<Button onClick={openCreate}>Create your first contact</Button>}
        onRowClick={openEdit}
        rowActionLabel="Edit"
        meta={data?.meta}
        onPageChange={setPage}
      />

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit contact' : 'New contact'}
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
              form="contact-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the owner can edit this contact' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="contacts"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="contact-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Name" error={errors.name}>
            <input className={inputClasses(errors.name)} {...register('name')} />
          </FormField>
          <FormField label="Email" error={errors.email}>
            <input className={inputClasses(errors.email)} {...register('email')} />
          </FormField>
          <FormField label="Phone">
            <input className={inputClasses(false)} {...register('phone')} />
          </FormField>
          <FormField label="Title">
            <input className={inputClasses(false)} {...register('title')} />
          </FormField>
          <FormField label="Company" htmlFor="contact-company">
            <RecordField
              control={control}
              id="contact-company"
              label="Company"
              selectedLabel={editing?.companyId?.name}
            />
          </FormField>
          <FormField label="Owner" htmlFor="contact-owner">
            <OwnerField control={control} id="contact-owner" />
          </FormField>
        </form>

        {editing?._id && (
          <div className="mt-6 border-t border-border pt-4">
            <h3 className="mb-2 text-sm font-semibold">Notes</h3>
            <NotesPanel entityType="contact" entityId={editing._id} />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeContact.mutate(editing._id)
          close()
        }}
        title="Delete this contact?"
        description={`This will permanently remove "${editing?.name}".${unlinks}`}
        confirmLabel="Delete"
      />
    </div>
  )
}
