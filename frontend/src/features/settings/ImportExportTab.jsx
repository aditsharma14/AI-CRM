// Settings → Import / Export: upload a CSV, map its columns, preview with per-row errors, dry run, import (a job, with
// progress); and download the org's records as CSV.
import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Download, Upload } from 'lucide-react'
import { useState } from 'react'
import { useForm } from 'react-hook-form'

import { api } from '../../api/client.js'
import { ErrorAlert } from '../../components/ErrorAlert.jsx'
import { FormField } from '../../components/FormField.jsx'
import { Badge } from '../../components/ui/Badge.jsx'
import { Button } from '../../components/ui/Button.jsx'
import { fieldClasses as inputClasses } from '../../components/ui/field-classes.js'
import { useMutationError } from '../../hooks.js'
import { IMPORT_FIELDS } from '../../lib/constants.js'
import { importMappingSchema } from '../../schemas/integrations.js'

const KINDS = { lead: 'Leads', contact: 'Contacts', company: 'Companies' }
const ROW_STATUS = {
  valid: ['Ready', 'success'],
  invalid: ['Error', 'danger'],
  duplicate_in_file: ['Repeated in file', 'warning'],
  duplicate_existing: ['Already exists', 'warning'],
}

const countsLine = (c) =>
  `${c.valid} ready · ${c.invalid} with errors · ${c.duplicateInFile} repeated in the file · ${c.duplicateExisting} already exist`
const blank = Object.fromEntries(
  ['name', 'email', 'phone', 'source', 'title', 'domain', 'industry', 'size'].map((f) => [f, '']),
)
const mappingOf = (values) => Object.fromEntries(Object.entries(values).filter(([, v]) => v))

export default function ImportExportTab() {
  return (
    <div className="flex flex-col gap-10">
      <ImportSection />
      <ExportSection />
    </div>
  )
}

function ImportSection() {
  const [kind, setKind] = useState('lead')
  const [job, setJob] = useState(null) // the upload: headers and a sample
  const [report, setReport] = useState(null) // { dryRun, counts, rows }
  const [jobId, setJobId] = useState(null) // set once the import is queued
  const form = useForm({ resolver: zodResolver(importMappingSchema), defaultValues: blank })

  const upload = useMutation({
    mutationFn: async (file) =>
      (
        await api.post(`/imports?resource=${kind}&filename=${encodeURIComponent(file.name)}`, await file.text(), {
          headers: { 'Content-Type': 'text/csv' },
        })
      ).data.data,
    onMutate: () => {
      setReport(null)
      setJobId(null)
    },
    onSuccess: (data) => {
      setJob(data)
      form.reset({ ...blank, ...data.suggestedMapping })
    },
  })
  const preview = useMutation({
    mutationFn: async (mapping) => (await api.post(`/imports/${job._id}/preview`, { mapping })).data.data,
    onSuccess: (data) => setReport({ dryRun: false, ...data }),
  })
  const dryRun = useMutation({
    mutationFn: async (mapping) => (await api.post(`/imports/${job._id}/apply`, { mapping, dryRun: true })).data.data,
    onSuccess: (data) => setReport({ dryRun: true, counts: data.counts, rows: data.issues }),
  })
  const start = useMutation({
    mutationFn: async (mapping) => (await api.post(`/imports/${job._id}/apply`, { mapping })).data.data,
    onSuccess: (data) => {
      setReport(null)
      setJobId(data._id)
    },
  })
  const running = useQuery({
    queryKey: ['imports', jobId],
    enabled: Boolean(jobId),
    queryFn: async () => (await api.get(`/imports/${jobId}`)).data.data,
    refetchInterval: (query) => (['done', 'failed'].includes(query.state.data?.state) ? false : 1000),
  })
  const error = useMutationError(upload, preview, dryRun, start)
  const run = (mutation) => form.handleSubmit((values) => mutation.mutate(mappingOf(values)))
  const progress = running.data

  return (
    <section className="flex flex-col gap-4">
      <h2 className="font-serif text-lg font-semibold">Import from CSV</h2>
      <p className="text-sm text-muted">
        UTF-8 CSV with a header row, up to 10,000 rows. Records you import are owned by you. People who already exist
        (same email, or same company name) are skipped.
      </p>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <FormField label="Import as" htmlFor="import-kind">
          <select
            id="import-kind"
            className={inputClasses(false)}
            value={kind}
            onChange={(e) => {
              setKind(e.target.value)
              setJob(null)
              setReport(null)
              setJobId(null)
            }}
          >
            {Object.entries(KINDS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="CSV file" htmlFor="import-file">
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            className={inputClasses(false)}
            onChange={(e) => e.target.files?.[0] && upload.mutate(e.target.files[0])}
          />
        </FormField>
      </div>
      <ErrorAlert message={error.message} />

      {job && !jobId && (
        <form className="flex flex-col gap-4 rounded-lg border border-border bg-card p-4" noValidate>
          <p className="text-sm">
            <span className="font-medium">{job.filename || 'Uploaded file'}</span> · {job.rowCount} rows. Say which
            column holds each field:
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {IMPORT_FIELDS[kind].map(([field, label]) => (
              <FormField key={field} label={label} htmlFor={`map-${field}`} error={form.formState.errors[field]}>
                <select
                  id={`map-${field}`}
                  className={inputClasses(form.formState.errors[field])}
                  {...form.register(field)}
                >
                  <option value="">— none —</option>
                  {job.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </FormField>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="secondary" onClick={run(preview)} disabled={preview.isPending}>
              Preview
            </Button>
            <Button type="button" variant="secondary" onClick={run(dryRun)} disabled={dryRun.isPending}>
              Dry run
            </Button>
            <Button type="button" onClick={run(start)} disabled={start.isPending}>
              <Upload size={14} strokeWidth={1.75} />
              Import
            </Button>
          </div>
        </form>
      )}

      {report && (
        <div className="flex flex-col gap-2">
          {report.dryRun && <p className="text-sm font-medium">Dry run: nothing was imported.</p>}
          <p className="text-sm">{countsLine(report.counts)}</p>
          {report.rows.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-xs uppercase text-muted">
                  <tr>
                    <th className="py-1 pr-3">Line</th>
                    <th className="py-1 pr-3">Result</th>
                    <th className="py-1 pr-3">Name</th>
                    <th className="py-1 pr-3">Problems</th>
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((row) => {
                    const [label, variant] = ROW_STATUS[row.status] ?? [row.status, 'default']
                    return (
                      <tr key={row.line} className="border-t border-border">
                        <td className="py-1 pr-3">{row.line}</td>
                        <td className="py-1 pr-3">
                          <Badge variant={variant}>{label}</Badge>
                        </td>
                        <td className="py-1 pr-3">{row.data?.name ?? ''}</td>
                        <td className="py-1 pr-3">
                          {(row.errors ?? []).map((message) => (
                            <span key={message} className="block text-danger">
                              {message}
                            </span>
                          ))}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {progress && (
        <div role="status" className="text-sm">
          {progress.state === 'done' ? (
            <p className="font-medium text-success">
              Import finished: {progress.progress.created} created, {progress.progress.skippedDuplicates} skipped as
              duplicates, {progress.progress.invalid} refused.
            </p>
          ) : progress.state === 'failed' ? (
            <ErrorAlert message={progress.error?.message ?? 'The import failed.'} />
          ) : (
            <p>
              Importing… processed {progress.progress.processed} of {progress.rowCount} rows.
            </p>
          )}
          {progress.state === 'done' && progress.errors.length > 0 && (
            <ul className="mt-1 text-danger">
              {progress.errors.map((e) => (
                <li key={e.line}>
                  Line {e.line}: {e.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

function ExportSection() {
  const [mine, setMine] = useState(false)
  const download = useMutation({
    mutationFn: async (resource) => {
      const res = await api.get(`/exports/${resource}`, {
        params: mine ? { ownerId: 'me' } : undefined,
        responseType: 'blob',
      })
      const url = URL.createObjectURL(res.data)
      const link = document.createElement('a')
      link.href = url
      link.download = `${resource}.csv`
      link.click()
      URL.revokeObjectURL(url)
    },
  })
  const error = useMutationError(download)
  return (
    <section className="flex flex-col gap-3">
      <h2 className="font-serif text-lg font-semibold">Export to CSV</h2>
      <p className="text-sm text-muted">Up to 50,000 records. Cells that start with = + - or @ are escaped.</p>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} />
        Only records I own
      </label>
      <div className="flex flex-wrap gap-2">
        {['leads', 'contacts', 'companies'].map((resource) => (
          <Button
            key={resource}
            variant="secondary"
            onClick={() => download.mutate(resource)}
            disabled={download.isPending}
          >
            <Download size={14} strokeWidth={1.75} />
            Export {resource}
          </Button>
        ))}
      </div>
      <ErrorAlert message={error.message} />
    </section>
  )
}
