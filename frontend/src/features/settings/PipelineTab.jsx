// Settings → Pipeline & Templates: stage labels and email templates.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Trash2 } from 'lucide-react'
import { useState } from 'react'
import { useFieldArray, useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { ConfirmDialog } from '../../components/Modal.jsx'
import { RowIconButton } from '../../components/RowIconButton.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { EmptyState } from '../../components/ui/EmptyState.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { Loader } from '../../components/ui/Loader.jsx'
import { useSession } from '../../context/useSession.js'
import { useDisclosure, useMutationError } from '../../hooks.js'
import { stagesSchema, templateSchema } from '../../schemas/org.js'

export default function PipelineTab() {
  const { can } = useSession()
  const queryClient = useQueryClient()
  const canConfigure = can('pipeline', 'configure')

  const {
    data: stages,
    isLoading,
    isError,
    error,
    refetch,
  } = useQuery({
    queryKey: ['org', 'pipeline-stages'],
    queryFn: async () => (await api.get('/org/pipeline-stages')).data.data,
  })
  // The form is seeded from the server's stages and keeps unsaved edits when they refetch (keepDirtyValues), so a
  // failed save keeps what was typed; a successful one resets the form to what was saved.
  const stageForm = useForm({
    resolver: zodResolver(stagesSchema),
    values: { stages: (stages ?? []).slice().sort((a, b) => a.order - b.order) },
    resetOptions: { keepDirtyValues: true },
  })
  const stageFields = useFieldArray({ control: stageForm.control, name: 'stages' })
  const stageErrors = stageForm.formState.errors.stages

  const saveStages = useMutation({
    mutationFn: (payload) => api.patch('/org/pipeline-stages', payload),
    onSuccess: (_data, payload) => {
      stageForm.reset({ stages: payload })
      queryClient.invalidateQueries({ queryKey: ['org', 'pipeline-stages'] })
    },
  })

  const { data: templates } = useQuery({
    queryKey: ['org', 'email-templates'],
    queryFn: async () => (await api.get('/org/email-templates')).data.data,
  })
  const templateForm = useForm({ resolver: zodResolver(templateSchema) })
  const createTemplate = useMutation({
    mutationFn: (values) => api.post('/org/email-templates', values),
    onSuccess: () => {
      templateForm.reset({ name: '', subject: '', body: '' })
      queryClient.invalidateQueries({ queryKey: ['org', 'email-templates'] })
    },
  })
  const [templateToDelete, setTemplateToDelete] = useState(null)
  const confirmDeleteTemplate = useDisclosure()
  const deleteTemplate = useMutation({
    mutationFn: (id) => api.delete(`/org/email-templates/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['org', 'email-templates'] }),
  })
  // A failed stage save keeps the draft (it's cleared only on success), so the user can retry.
  const stagesError = useMutationError(saveStages)
  const templateError = useMutationError(createTemplate, deleteTemplate)

  if (isLoading) return <Loader className="h-6 w-6" />
  // An empty stage list would read as "this org has no stages", and saving from it would be wrong.
  if (isError) return <ErrorAlert error={error} onRetry={refetch} />

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h2 className="mb-3 font-serif text-lg font-semibold">Pipeline stages</h2>
        <p className="mb-3 text-sm text-muted">
          These labels show up everywhere a deal's stage is displayed. The stages that close a deal as won or lost are
          set when the pipeline is configured (the <code>closes</code> flag) — only their labels can be changed here.
        </p>
        <div className="flex flex-col gap-2">
          {stageFields.fields.map((stage, i) => (
            <div key={stage.id}>
              <div className="flex items-center gap-2">
                <input
                  disabled={!canConfigure}
                  aria-label={`Label for stage ${stage.key}`}
                  aria-invalid={stageErrors?.[i]?.label ? true : undefined}
                  className={`${inputClasses(stageErrors?.[i]?.label)} min-w-0 sm:max-w-xs`}
                  {...stageForm.register(`stages.${i}.label`)}
                />
                <span className="font-mono text-xs text-muted">{stage.key}</span>
              </div>
              {stageErrors?.[i]?.label && <p className="mt-1 text-xs text-danger">{stageErrors[i].label.message}</p>}
            </div>
          ))}
        </div>
        <ErrorAlert message={stagesError.message} className="mt-3" />
        {canConfigure && stageForm.formState.isDirty && (
          <Button
            className="mt-3"
            disabled={saveStages.isPending}
            onClick={stageForm.handleSubmit(({ stages: next }) => saveStages.mutate(next))}
          >
            Save stage names
          </Button>
        )}
      </div>

      <div>
        <h2 className="mb-3 font-serif text-lg font-semibold">Email templates</h2>
        <ErrorAlert message={templateError.message} />
        {canConfigure && (
          <form
            onSubmit={templateForm.handleSubmit((v) => createTemplate.mutate(v))}
            className="mb-4 flex flex-col gap-3 rounded-lg border border-border bg-card p-4"
          >
            <FormField label="Name" error={templateForm.formState.errors.name}>
              <input className={inputClasses(templateForm.formState.errors.name)} {...templateForm.register('name')} />
            </FormField>
            <FormField label="Subject" error={templateForm.formState.errors.subject}>
              <input
                className={inputClasses(templateForm.formState.errors.subject)}
                {...templateForm.register('subject')}
              />
            </FormField>
            <FormField label="Body" error={templateForm.formState.errors.body}>
              <textarea
                rows={3}
                className={inputClasses(templateForm.formState.errors.body)}
                {...templateForm.register('body')}
              />
            </FormField>
            <Button type="submit" disabled={createTemplate.isPending} className="self-start">
              Add template
            </Button>
          </form>
        )}
        {templates?.length ? (
          <ul className="flex flex-col gap-2">
            {templates.map((t) => (
              <li
                key={t._id}
                className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-sm"
              >
                <div className="min-w-0">
                  <p className="font-medium">{t.name}</p>
                  <p className="break-words text-xs text-muted">{t.subject}</p>
                </div>
                {canConfigure && (
                  <RowIconButton
                    onClick={() => {
                      setTemplateToDelete(t)
                      confirmDeleteTemplate.open()
                    }}
                    label={`Delete template ${t.name}`}
                  >
                    <Trash2 size={16} strokeWidth={1.75} />
                  </RowIconButton>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title="No email templates yet"
            description="Templates you create for AI email generation will show up here."
          />
        )}
      </div>

      <ConfirmDialog
        isOpen={confirmDeleteTemplate.isOpen}
        onClose={confirmDeleteTemplate.close}
        onConfirm={() => deleteTemplate.mutate(templateToDelete._id)}
        title="Delete this template?"
        description={`"${templateToDelete?.name}" will be permanently removed.`}
        confirmLabel="Delete"
      />
    </div>
  )
}
