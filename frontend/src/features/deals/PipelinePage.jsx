// The pipeline: a Kanban board from md up (Board.jsx, dragged moves), the deal table and cards below md or on request,
// and the deal form either way. Every stage change goes through PATCH /deals/:id/move-stage.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { lazy, Suspense, useCallback, useState } from 'react'
import { useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { moveStage } from '../../api/mutations.js'
import { DataTable } from '../../components/DataTable.jsx'
import { EditConflict } from '../../components/EditConflict.jsx'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog, Modal } from '../../components/Modal.jsx'
import { ContactsField, OwnerField, RecordField } from '../../components/pickers.jsx'
import { Toast } from '../../components/Toast.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { PageHeader } from '../../components/ui/PageHeader.jsx'
import { Select } from '../../components/ui/Select.jsx'
import { useSession } from '../../context/useSession.js'
import {
  useCrudQuery,
  useCursorPagination,
  useDisclosure,
  useMutationError,
  useOpenFromUrl,
  usePipelineStages,
} from '../../hooks.js'
import { canModifyRecord, CURRENCIES } from '../../lib/constants.js'
import { changedFields } from '../../lib/editConflict.js'
import { useMediaQuery } from '../../lib/useMediaQuery.js'
import { formatCurrency } from '../../lib/utils.js'
import { idOf } from '../../pickerData.js'
import { dealSchema } from '../../schemas/deals.js'
import { useEditConflict } from '../../useEditConflict.js'
import NotesPanel from '../notes/NotesPanel.jsx'
import { useBoard } from './useBoard.js'

// dnd-kit lives in this chunk only, and a phone (which gets the list) never downloads it.
const Board = lazy(() => import('./Board.jsx'))

const STAGE_VARIANT = { won: 'success', lost: 'danger' }

/**
 * Moving a deal to a new stage has to go through PATCH /deals/:id/move-stage,
 * not the generic PATCH /deals/:id — that's the endpoint that knows "moving
 * to won/lost also sets status + closedAt and logs/notifies" (see
 * dealsService.moveStage on the backend). The plain update endpoint would
 * silently skip all of that.
 */
function useMoveStage(onConflict) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: moveStage,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['deals'] }),
    onError: (err) => {
      // 409 CONFLICT: someone moved the deal first, so what the dialog shows is stale. Refetch the deals and the
      // pipeline, and let the page say so.
      if (err?.response?.status !== 409 || err.response.data?.error?.code !== 'CONFLICT') return
      queryClient.invalidateQueries({ queryKey: ['deals'] })
      queryClient.invalidateQueries({ queryKey: ['org', 'pipeline-stages'] })
      onConflict()
    },
  })
}

const CONFLICT_NOTICE = 'This deal was moved by someone else'

export default function PipelinePage() {
  const pager = useCursorPagination({ sort: '-createdAt' })
  const [editing, setEditing] = useState(null)
  const edit = useEditConflict({ editing, setEditing })
  const [notice, setNotice] = useState(null)
  // md and up gets the board unless the user picks the list; without matchMedia (jsdom) the list, as before the board.
  const isWide = useMediaQuery('(min-width: 768px)', false)
  const [view, setView] = useState('board')
  const showBoard = isWide && view === 'board'
  const [ownerId, setOwnerId] = useState('')
  const dismissNotice = useCallback(() => setNotice(null), [])
  const confirmDelete = useDisclosure()
  const { user, can } = useSession()
  // Members can open anyone's deal but only change (or move) their own.
  const readOnly = Boolean(editing?._id) && !canModifyRecord(user, editing)

  const deals = useCrudQuery('deals')
  const { data, isLoading, isError } = deals.useList({ cursor: pager.cursor, limit: pager.limit, sort: '-createdAt' })
  const board = useBoard(ownerId || undefined, { enabled: showBoard })
  const members = useQuery({
    queryKey: ['org', 'members'],
    queryFn: async () => (await api.get('/org/members')).data.data,
    enabled: showBoard,
  })
  const createDeal = deals.useCreate()
  const updateDeal = deals.useUpdate()
  const removeDeal = deals.useRemove()
  // The dialog is closed on a conflict: its deal is stale, and reopening shows the refetched one.
  const moveStage = useMoveStage(() => {
    setEditing(null)
    setNotice(CONFLICT_NOTICE)
  })
  const { stages, labelFor } = usePipelineStages()
  // Save and move fail inside the open dialog; delete closes it first, so
  // its error shows on the page instead.
  const dialogError = useMutationError(createDeal, updateDeal, moveStage)
  const deleteError = useMutationError(removeDeal)

  const {
    register,
    control,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting, dirtyFields },
  } = useForm({ resolver: zodResolver(dealSchema) })

  const openCreate = () => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
    reset({
      title: '',
      value: 0,
      stageKey: stages[0]?.key ?? '',
      currency: user?.org?.currency ?? 'INR',
      companyId: '',
      contactIds: [],
      ownerId: user?.id ?? '',
    })
    setEditing({})
  }
  const openEdit = (deal) => {
    edit.clear()
    dialogError.reset()
    deleteError.reset()
    reset({
      ...deal,
      companyId: idOf(deal.companyId),
      contactIds: (deal.contactIds ?? []).map(idOf),
      ownerId: idOf(deal.ownerId),
    })
    setEditing(deal)
  }
  const close = () => setEditing(null)
  useOpenFromUrl('deals', openEdit)

  const onSubmit = async (values) => {
    // An edit sends only the fields the user changed, with the updatedAt they saw: a stale save is a 409, never an
    // overwrite. A stage change and the other edits are one request (one transaction on the backend), so a failure
    // leaves the deal untouched and a retry resends the same save.
    const changes = editing?._id ? changedFields(values, dirtyFields, editing) : values
    const { stageKey, ...rest } = changes
    const token = { ifUpdatedAt: editing?.updatedAt }
    try {
      if (!editing?._id) await createDeal.mutateAsync(values)
      else if (stageKey !== undefined && stageKey !== editing.stageKey)
        await moveStage.mutateAsync({ id: editing._id, stageKey, fields: { ...rest, ...token } })
      else if (Object.keys(rest).length > 0) await updateDeal.mutateAsync({ id: editing._id, ...rest, ...token })
      close()
    } catch (err) {
      // A stale save is shown by EditConflict, any other error via dialogError; the dialog keeps what the user typed.
      edit.noteFailure(err, changes)
    }
  }

  const columns = [
    { key: 'title', header: 'Deal' },
    { key: 'value', header: 'Value', render: (row) => formatCurrency(row.value, row.currency) },
    {
      key: 'stageKey',
      header: 'Stage',
      render: (row) => <Badge variant={STAGE_VARIANT[row.stageKey]}>{labelFor(row.stageKey)}</Badge>,
    },
    { key: 'company', header: 'Company', render: (row) => row.companyId?.name ?? '—' },
  ]

  return (
    <div>
      <PageHeader
        title="Pipeline"
        actions={
          <>
            {isWide && (
              <div role="group" aria-label="View" className="flex rounded-md border border-border-strong p-0.5">
                {[
                  ['board', 'Board'],
                  ['list', 'List'],
                ].map(([key, label]) => (
                  <Button
                    key={key}
                    size="sm"
                    variant={view === key ? 'primary' : 'ghost'}
                    aria-pressed={view === key}
                    onClick={() => setView(key)}
                  >
                    {label}
                  </Button>
                ))}
              </div>
            )}
            {showBoard && (
              <Select aria-label="Owner" value={ownerId} onChange={(e) => setOwnerId(e.target.value)}>
                <option value="">All owners</option>
                {(members.data ?? []).map((m) => (
                  <option key={m._id} value={m._id}>
                    {m.name}
                  </option>
                ))}
              </Select>
            )}
            <Button onClick={openCreate}>New deal</Button>
          </>
        }
      />

      <Toast message={notice} onDismiss={dismissNotice} />
      {!editing && <ErrorAlert message={deleteError.message} />}

      {showBoard ? (
        <BoardView
          board={board}
          onOpen={openEdit}
          onNotice={setNotice}
          ownerId={ownerId || undefined}
          onCreate={openCreate}
        />
      ) : (
        <DataTable
          columns={columns}
          rows={data?.data ?? []}
          isLoading={isLoading}
          isError={isError}
          emptyTitle="No deals yet"
          emptyDescription="Convert a lead or create a deal directly to start the pipeline."
          emptyAction={<Button onClick={openCreate}>Create your first deal</Button>}
          onRowClick={openEdit}
          rowActionLabel="Edit"
          cursorPager={
            data?.meta && {
              ...pager,
              hasMore: data.meta.hasMore,
              onNext: () => pager.next(data.meta.nextCursor),
              onPrev: pager.prev,
            }
          }
        />
      )}

      <Modal
        isOpen={Boolean(editing)}
        onClose={close}
        title={editing?._id ? 'Edit deal' : 'New deal'}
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
              form="deal-form"
              disabled={isSubmitting || readOnly}
              title={readOnly ? 'Only the owner can edit this deal' : undefined}
            >
              {editing?._id ? 'Save' : 'Create'}
            </Button>
          </>
        }
      >
        {edit.conflict ? (
          <EditConflict
            resource="deals"
            id={editing._id}
            mine={edit.conflict.mine}
            onKeepMine={edit.keepMine}
            kept={edit.conflict.kept}
            describe={(field, text) => (field === 'stageKey' ? labelFor(text) : undefined)}
            onUseTheirs={(latest) => edit.useTheirs(latest, openEdit)}
          />
        ) : (
          <ErrorAlert message={dialogError.message} />
        )}
        <form id="deal-form" onSubmit={handleSubmit(onSubmit)}>
          <FormField label="Title" htmlFor="deal-title" error={errors.title}>
            <input id="deal-title" className={inputClasses(errors.title)} {...register('title')} />
          </FormField>
          <FormField label="Value" htmlFor="deal-value" error={errors.value}>
            <input
              id="deal-value"
              type="number"
              step="0.01"
              className={inputClasses(errors.value)}
              {...register('value')}
            />
          </FormField>
          <FormField label="Currency" htmlFor="deal-currency">
            <select id="deal-currency" className={inputClasses(false)} {...register('currency')}>
              {CURRENCIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </FormField>
          <FormField label="Company" htmlFor="deal-company">
            <RecordField control={control} id="deal-company" label="Company" selectedLabel={editing?.companyId?.name} />
          </FormField>
          <FormField label="Contacts" htmlFor="deal-contacts">
            <ContactsField
              control={control}
              id="deal-contacts"
              names={Object.fromEntries((editing?.contactIds ?? []).map((c) => [idOf(c), c.name]))}
            />
          </FormField>
          <FormField label="Owner" htmlFor="deal-owner">
            <OwnerField control={control} id="deal-owner" />
          </FormField>
          <FormField label="Stage" htmlFor="deal-stage">
            <select
              // Remount once the stages arrive, so RHF re-applies the deal's stage
              // instead of the browser defaulting to the first option.
              key={stages.length}
              id="deal-stage"
              className={inputClasses(false)}
              {...register('stageKey')}
            >
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </FormField>
        </form>

        {editing?._id && (
          <div className="mt-6 border-t border-border pt-4">
            <h3 className="mb-2 text-sm font-semibold">Notes</h3>
            <NotesPanel entityType="deal" entityId={editing._id} />
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={confirmDelete.isOpen}
        onClose={confirmDelete.close}
        onConfirm={() => {
          removeDeal.mutate(editing._id)
          close()
        }}
        title="Delete this deal?"
        description={`This will permanently remove "${editing?.title}".`}
        confirmLabel="Delete"
      />
    </div>
  )
}

/** The board's loading, error and empty states around Board itself. */
function BoardView({ board, ownerId, onOpen, onNotice, onCreate }) {
  if (board.isLoading)
    return (
      <p role="status" aria-label="Loading the board" className="py-10 text-center text-sm text-muted">
        Loading the board…
      </p>
    )
  if (board.isError) return <ErrorAlert message="Couldn't load the board. Please try again." />
  const { stages, orphans } = board.data
  const total = stages.reduce((n, s) => n + s.count, orphans.count)
  if (total === 0 && !ownerId) {
    return (
      <div className="py-10 text-center text-sm text-muted">
        <p>No deals yet. Convert a lead or create a deal directly to start the pipeline.</p>
        <Button className="mt-3" onClick={onCreate}>
          Create your first deal
        </Button>
      </div>
    )
  }
  return (
    <Suspense
      fallback={
        <p role="status" aria-label="Loading the board" className="py-10 text-center text-sm text-muted">
          Loading the board…
        </p>
      }
    >
      <Board board={board.data} ownerId={ownerId} onOpen={onOpen} onNotice={onNotice} />
    </Suspense>
  )
}
