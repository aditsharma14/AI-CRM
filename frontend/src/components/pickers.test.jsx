// The owner, company and contacts pickers: who may choose, what is searched on the server, what a form receives.
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { http } from 'msw'
import { useForm, useWatch } from 'react-hook-form'
import { describe, expect, it } from 'vitest'

import { makeMember, makeUser } from '../../tests/factories.js'
import { renderWithProviders } from '../../tests/render.jsx'
import { API, ok, page, server } from '../../tests/server.js'
import { ContactsField, OwnerField, RecordField } from './pickers.jsx'

const MEMBERS = [makeMember('owner'), makeMember('member', { name: 'Mia Member' })]
const ACME = '60b000000000000000000001'
const GLOBEX = '60b000000000000000000002'

function Harness({ initial }) {
  const { control } = useForm({ defaultValues: initial })
  return (
    <form>
      <OwnerField control={control} id="owner" />
      <RecordField control={control} id="company" label="Company" selectedLabel="Acme" />
      <ContactsField control={control} id="contacts" />
      <output data-testid="values">{JSON.stringify(useWatch({ control }))}</output>
    </form>
  )
}

const values = () => JSON.parse(screen.getByTestId('values').textContent)

function serve() {
  const seen = []
  server.use(
    http.get(`${API}/org/members`, () => ok(MEMBERS)),
    http.get(`${API}/companies`, ({ request }) => {
      seen.push(new URL(request.url).searchParams.get('q'))
      const q = (new URL(request.url).searchParams.get('q') ?? '').toLowerCase()
      return page(
        [
          { _id: ACME, name: 'Acme' },
          { _id: GLOBEX, name: 'Globex' },
        ].filter((c) => c.name.toLowerCase().includes(q)),
      )
    }),
    http.get(`${API}/contacts`, () => page([{ _id: '60c000000000000000000001', name: 'Ann Contact' }])),
  )
  return seen
}

describe('OwnerField', () => {
  it('lets a manager choose another member, and the form holds that member id', async () => {
    serve()
    const user = userEvent.setup()
    renderWithProviders(<Harness initial={{ ownerId: MEMBERS[0]._id, companyId: '', contactIds: [] }} />, {
      session: makeUser('manager'),
    })
    const owner = await screen.findByRole('combobox', { name: 'Owner' })
    await waitFor(() => expect(owner).toHaveValue('The owner'))
    await user.click(owner)
    await user.click(await screen.findByRole('option', { name: 'Mia Member' }))
    expect(values().ownerId).toBe(MEMBERS[1]._id)
  })

  it('shows a member the owner as text, with nothing to choose', async () => {
    serve()
    renderWithProviders(<Harness initial={{ ownerId: MEMBERS[1]._id, companyId: '', contactIds: [] }} />, {
      session: makeUser('member'),
    })
    expect(await screen.findByText('Mia Member')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: 'Owner' })).not.toBeInTheDocument()
  })
})

describe('RecordField', () => {
  it('names the saved company before any search, searches the server as the user types, and can clear it', async () => {
    const seen = serve()
    const user = userEvent.setup()
    renderWithProviders(<Harness initial={{ ownerId: '', companyId: ACME, contactIds: [] }} />, {
      session: makeUser('manager'),
    })
    const company = await screen.findByRole('combobox', { name: 'Company' })
    expect(company).toHaveValue('Acme')

    await user.click(company)
    await user.clear(company)
    await user.type(company, 'glo')
    await waitFor(() => expect(seen).toContain('glo'))
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Acme' })).not.toBeInTheDocument())
    await user.click(await screen.findByRole('option', { name: 'Globex' }))
    expect(values().companyId).toBe(GLOBEX)

    await user.click(company)
    await user.click(await screen.findByRole('option', { name: 'None' }))
    expect(values().companyId).toBe('')
  })
})

describe('ContactsField', () => {
  it('adds a contact as a named chip, removes it, and the form holds the ids', async () => {
    serve()
    const user = userEvent.setup()
    renderWithProviders(<Harness initial={{ ownerId: '', companyId: '', contactIds: [] }} />, {
      session: makeUser('manager'),
    })
    const add = await screen.findByRole('combobox', { name: 'Add a contact' })
    await user.click(add)
    await user.click(await screen.findByRole('option', { name: 'Ann Contact' }))
    expect(values().contactIds).toEqual(['60c000000000000000000001'])
    expect(screen.getByRole('list', { name: 'Chosen contacts' })).toHaveTextContent('Ann Contact')

    await user.click(screen.getByRole('button', { name: 'Remove Ann Contact' }))
    expect(values().contactIds).toEqual([])
  })
})
