// Settings → Import / Export: upload, column mapping, preview with per-row errors, dry run, progress; export download.
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http, HttpResponse } from 'msw'
import { describe, expect, it, vi } from 'vitest'

import { makeUser } from '../../../tests/factories.js'
import { renderWithProviders } from '../../../tests/render.jsx'
import { API, ok, server } from '../../../tests/server.js'
import SettingsPage from './SettingsPage.jsx'

const upload = {
  _id: 'imp-1',
  resource: 'lead',
  filename: 'people.csv',
  state: 'uploaded',
  headers: ['Full name', 'E-mail', 'Phone'],
  rowCount: 3,
  mapping: null,
  progress: { cursor: 0, processed: 0, created: 0, skippedDuplicates: 0, invalid: 0 },
  errors: [],
  error: null,
  createdAt: '2026-11-02T00:00:00.000Z',
  sample: [['Ada', 'ada@x.test', '']],
  suggestedMapping: { email: 'E-mail', phone: 'Phone' },
}
const file = () => new File(['Full name,E-mail,Phone\nAda,ada@x.test,\n'], 'people.csv', { type: 'text/csv' })

async function openTab(role = 'member') {
  const user = userEvent.setup()
  renderWithProviders(<SettingsPage />, { session: makeUser(role) })
  await user.click(await screen.findByRole('tab', { name: 'Import / Export' }))
  return user
}
async function pickFile(user) {
  await user.upload(await screen.findByLabelText('CSV file'), file())
  await screen.findByText('people.csv')
}

describe('import', () => {
  it('is open to every role, and uploads the raw CSV for the chosen kind of record', async () => {
    let seen
    server.use(
      http.post(`${API}/imports`, async ({ request }) => {
        seen = { url: new URL(request.url), type: request.headers.get('content-type'), text: await request.text() }
        return ok(upload, null, 201)
      }),
    )
    const user = await openTab('member')
    await user.selectOptions(screen.getByLabelText('Import as'), 'lead')
    await pickFile(user)
    expect(seen.url.searchParams.get('resource')).toBe('lead')
    expect(seen.type).toMatch(/text\/csv/)
    expect(seen.text).toContain('Ada,ada@x.test')
  })

  it('prefills the mapping from the suggestion and asks for the name column', async () => {
    server.use(http.post(`${API}/imports`, () => ok(upload, null, 201)))
    const user = await openTab()
    await pickFile(user)
    expect(screen.getByLabelText('Email')).toHaveValue('E-mail')
    expect(screen.getByLabelText('Name')).toHaveValue('')
    let calls = 0
    server.use(http.post(`${API}/imports/imp-1/preview`, () => (calls++, ok({}))))
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(await screen.findByText('Choose the column that holds the name')).toBeInTheDocument()
    expect(calls).toBe(0)
  })

  it('previews the first rows with per-row errors and the counts', async () => {
    let body
    server.use(
      http.post(`${API}/imports`, () => ok(upload, null, 201)),
      http.post(`${API}/imports/imp-1/preview`, async ({ request }) => {
        body = await request.json()
        return ok({
          counts: { total: 3, valid: 1, invalid: 1, duplicateInFile: 0, duplicateExisting: 1 },
          rows: [
            { line: 2, status: 'valid', data: { name: 'Ada', email: 'ada@x.test' } },
            { line: 3, status: 'invalid', data: { email: 'b@x.test' }, errors: ['name: Too small'] },
            { line: 4, status: 'duplicate_existing', data: { name: 'Cy', email: 'cy@x.test' } },
          ],
        })
      }),
    )
    const user = await openTab()
    await pickFile(user)
    await user.selectOptions(screen.getByLabelText('Name'), 'Full name')
    await user.click(screen.getByRole('button', { name: 'Preview' }))
    expect(
      await screen.findByText('1 ready · 1 with errors · 0 repeated in the file · 1 already exist'),
    ).toBeInTheDocument()
    expect(body).toEqual({ mapping: { name: 'Full name', email: 'E-mail', phone: 'Phone' } })
    const rows = screen.getAllByRole('row')
    expect(within(rows[2]).getByText('name: Too small')).toBeInTheDocument()
    expect(within(rows[3]).getByText('Already exists')).toBeInTheDocument()
  })

  it('a dry run reports without importing', async () => {
    let applied
    server.use(
      http.post(`${API}/imports`, () => ok(upload, null, 201)),
      http.post(`${API}/imports/imp-1/apply`, async ({ request }) => {
        applied = await request.json()
        return ok({ counts: { total: 3, valid: 2, invalid: 1, duplicateInFile: 0, duplicateExisting: 0 }, issues: [] })
      }),
    )
    const user = await openTab()
    await pickFile(user)
    await user.selectOptions(screen.getByLabelText('Name'), 'Full name')
    await user.click(screen.getByRole('button', { name: 'Dry run' }))
    expect(await screen.findByText(/Dry run: nothing was imported/)).toBeInTheDocument()
    expect(applied.dryRun).toBe(true)
  })

  it('imports, shows progress while the worker runs, and ends with a summary', async () => {
    const states = [
      { state: 'queued', progress: { ...upload.progress } },
      { state: 'running', progress: { cursor: 100, processed: 1, created: 1, skippedDuplicates: 0, invalid: 0 } },
      {
        state: 'done',
        progress: { cursor: 3, processed: 3, created: 2, skippedDuplicates: 1, invalid: 0 },
        finishedAt: '2026-11-02T00:01:00.000Z',
      },
    ]
    let polls = 0
    server.use(
      http.post(`${API}/imports`, () => ok(upload, null, 201)),
      http.post(`${API}/imports/imp-1/apply`, () => ok({ ...upload, ...states[0] }, null, 202)),
      http.get(`${API}/imports/imp-1`, () => ok({ ...upload, ...states[Math.min(++polls, 2)] })),
    )
    const user = await openTab()
    await pickFile(user)
    await user.selectOptions(screen.getByLabelText('Name'), 'Full name')
    await user.click(screen.getByRole('button', { name: 'Import' }))
    expect(
      await screen.findByText(/Import finished: 2 created, 1 skipped as duplicates, 0 refused/, {}, { timeout: 8000 }),
    ).toBeInTheDocument()
  }, 15000)

  it('a refused file (the server says why) is shown', async () => {
    server.use(
      http.post(`${API}/imports`, () =>
        HttpResponse.json(
          {
            success: false,
            data: null,
            error: { code: 'INVALID_ENCODING', message: 'The file is not valid UTF-8 (save it as "CSV UTF-8").' },
            meta: null,
          },
          { status: 400 },
        ),
      ),
    )
    const user = await openTab()
    await user.upload(await screen.findByLabelText('CSV file'), file())
    expect(await screen.findByText(/not valid UTF-8/)).toBeInTheDocument()
  })
})

describe('export', () => {
  it("downloads the chosen records as a file, only the user's own when asked", async () => {
    const hits = []
    server.use(
      http.get(`${API}/exports/:resource`, ({ request, params }) => {
        hits.push({ resource: params.resource, ownerId: new URL(request.url).searchParams.get('ownerId') })
        return new HttpResponse('name,email\r\nAda,ada@x.test\r\n', {
          headers: { 'content-type': 'text/csv; charset=utf-8' },
        })
      }),
    )
    const create = vi.fn(() => 'blob:x')
    URL.createObjectURL = create
    URL.revokeObjectURL = vi.fn()
    const user = await openTab()
    await user.click(screen.getByRole('button', { name: 'Export leads' }))
    await waitFor(() => expect(hits).toEqual([{ resource: 'leads', ownerId: null }]))
    await user.click(screen.getByLabelText('Only records I own'))
    await user.click(screen.getByRole('button', { name: 'Export companies' }))
    await waitFor(() => expect(hits[1]).toEqual({ resource: 'companies', ownerId: 'me' }))
    expect(create).toHaveBeenCalledTimes(2)
  })
})
