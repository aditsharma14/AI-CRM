// What the record forms send now: a cleared field is sent as a clear (D16), the owner, company and contacts are chosen from
// pickers (D17, D18), and an event cannot end before it starts (D19).
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, page, server } from '../../tests/server.js'
import CalendarPage from './calendar/CalendarPage.jsx'
import PipelinePage from './deals/PipelinePage.jsx'
import LeadsPage from './leads/LeadsPage.jsx'

const ACME = '60b000000000000000000001'
const ANN = '60c000000000000000000001'
const MANAGER = makeUser('manager')
const MEMBER = makeMember('member', { name: 'Mia Member' })
const LEAD = {
  _id: 'l1',
  name: 'Acme lead',
  status: 'new',
  phone: '555 0100 99',
  ownerId: MANAGER.id,
  companyId: { _id: ACME, name: 'Acme' },
  updatedAt: '2026-10-01T00:00:00.000Z',
}

function serveLeads() {
  const patches = []
  server.use(
    http.get(`${API}/leads`, () => page([LEAD])),
    http.get(`${API}/notes`, () => page([])),
    http.get(`${API}/org/members`, () => ok([makeMember('manager'), MEMBER])),
    http.get(`${API}/companies`, () => page([{ _id: ACME, name: 'Acme' }])),
    http.patch(`${API}/leads/:id`, async ({ request }) => {
      patches.push(await request.json())
      return ok(LEAD)
    }),
  )
  return patches
}

async function openLead(user) {
  renderWithProviders(<LeadsPage />, { session: MANAGER })
  await user.click(await screen.findByRole('cell', { name: 'Acme lead', hidden: true }))
  return within(await screen.findByRole('dialog', { name: 'Edit lead' }))
}

describe('the lead form', () => {
  it('sends a cleared phone as a clear, and nothing else it did not change', async () => {
    const patches = serveLeads()
    const user = userEvent.setup()
    const dialog = await openLead(user)
    await user.clear(dialog.getByLabelText('Phone'))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ phone: '', ifUpdatedAt: LEAD.updatedAt })
  })

  it('names the saved company and owner, and sends the new owner a manager picks', async () => {
    const patches = serveLeads()
    const user = userEvent.setup()
    const dialog = await openLead(user)
    expect(dialog.getByRole('combobox', { name: 'Company' })).toHaveValue('Acme')
    const owner = dialog.getByRole('combobox', { name: 'Owner' })
    await waitFor(() => expect(owner).toHaveValue('The manager'))
    await user.click(owner)
    await user.click(await screen.findByRole('option', { name: 'Mia Member' }))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ ownerId: MEMBER._id, ifUpdatedAt: LEAD.updatedAt })
  })

  it('shows a member their own name as the owner, with nothing to choose', async () => {
    serveLeads()
    server.use(http.get(`${API}/leads`, () => page([{ ...LEAD, ownerId: MEMBER._id }])))
    const user = userEvent.setup()
    renderWithProviders(<LeadsPage />, { session: makeUser('member') })
    await user.click(await screen.findByRole('cell', { name: 'Acme lead', hidden: true }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit lead' }))
    expect(await dialog.findByText('Mia Member')).toBeInTheDocument()
    expect(dialog.queryByRole('combobox', { name: 'Owner' })).not.toBeInTheDocument()
  })
})

describe('the deal form', () => {
  it('creates a deal with its company, contacts and currency', async () => {
    const creates = []
    server.use(
      http.get(`${API}/deals`, () => page([])),
      http.get(`${API}/deals/board`, () => ok({ stages: [], total: 0 })),
      http.get(`${API}/org/pipeline-stages`, () => ok([{ key: 'new', label: 'New', order: 0 }])),
      http.get(`${API}/org/members`, () => ok([makeMember('manager')])),
      http.get(`${API}/companies`, () => page([{ _id: ACME, name: 'Acme' }])),
      http.get(`${API}/contacts`, () => page([{ _id: ANN, name: 'Ann Contact' }])),
      http.post(`${API}/deals`, async ({ request }) => {
        creates.push(await request.json())
        return ok({ _id: 'd9' })
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<PipelinePage />, { session: MANAGER })
    await user.click((await screen.findAllByRole('button', { name: /new deal/i }))[0])
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByLabelText('Title'), 'Big deal')
    await user.selectOptions(dialog.getByLabelText('Currency'), 'USD')
    await user.click(dialog.getByRole('combobox', { name: 'Company' }))
    await user.click(await screen.findByRole('option', { name: 'Acme' }))
    await user.click(dialog.getByRole('combobox', { name: 'Add a contact' }))
    await user.click(await screen.findByRole('option', { name: 'Ann Contact' }))
    await user.click(dialog.getByRole('button', { name: 'Create' }))
    await waitFor(() => expect(creates).toHaveLength(1))
    expect(creates[0]).toMatchObject({ title: 'Big deal', currency: 'USD', companyId: ACME, contactIds: [ANN] })
  })
})

describe('the event form', () => {
  it('refuses an end before the start, in words, and sends nothing', async () => {
    let posts = 0
    server.use(
      http.get(`${API}/activities`, () => page([])),
      http.get(`${API}/org/members`, () => ok([makeMember('manager')])),
      http.post(`${API}/activities`, () => {
        posts += 1
        return ok({ _id: 'e1' })
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click((await screen.findAllByRole('button', { name: /^1\b/ }))[0])
    const dialog = within(await screen.findByRole('dialog'))
    await user.type(dialog.getByLabelText('Title'), 'Call')
    await user.clear(dialog.getByLabelText('Starts'))
    await user.type(dialog.getByLabelText('Starts'), '2026-11-02T10:00')
    await user.type(dialog.getByLabelText(/Ends/), '2026-11-02T09:00')
    await user.click(dialog.getByRole('button', { name: 'Create' }))
    expect(await dialog.findByText('The end must not be before the start')).toBeInTheDocument()
    expect(posts).toBe(0)
  })

  it('sends a cleared end as a clear when an event is edited', async () => {
    const patches = []
    const now = new Date()
    const at = (hour) => new Date(now.getFullYear(), now.getMonth(), 15, hour).toISOString()
    const EVENT = {
      _id: 'e1',
      type: 'event',
      title: 'Call',
      startAt: at(9),
      endAt: at(10),
      assigneeId: MANAGER.id,
      updatedAt: '2027-03-01T00:00:00.000Z',
    }
    server.use(
      http.get(`${API}/activities`, () => page([EVENT])),
      http.get(`${API}/org/members`, () => ok([makeMember('manager')])),
      http.patch(`${API}/activities/:id`, async ({ request }) => {
        patches.push(await request.json())
        return ok(EVENT)
      }),
    )
    const user = userEvent.setup()
    renderWithProviders(<CalendarPage />, { session: MANAGER })
    await user.click(await screen.findByText('Call'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Edit event' }))
    await user.clear(dialog.getByLabelText(/Ends/))
    await user.click(dialog.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(patches).toHaveLength(1))
    expect(patches[0]).toEqual({ endAt: '', ifUpdatedAt: EVENT.updatedAt })
  })
})
