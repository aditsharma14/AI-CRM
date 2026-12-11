// The demo's integrations: the SSRF refusal at save, the CSV import (dry run writes nothing, the real one creates leads
// owned by the importer) and the export's formula escape. The shapes are pinned by contract.test.js.
import { beforeEach, describe, expect, it } from 'vitest'

import { server } from '../../tests/server.js'
import { api, setAccessToken } from '../api/client.js'
import { createDemoApi } from './handlers.js'
import { DEMO_ACCOUNTS } from './seed.js'

let demo
beforeEach(async () => {
  demo = createDemoApi()
  server.use(...demo.handlers)
  const login = await api.post('/auth/login', { email: DEMO_ACCOUNTS.manager.email, password: 'x' })
  setAccessToken(login.data.data.accessToken)
})

const upload = async (text) =>
  (await api.post('/imports?resource=lead&filename=l.csv', text, { headers: { 'Content-Type': 'text/csv' } })).data.data
const mapping = { name: 'Name', email: 'Email' }

describe('demo integrations', () => {
  it('a manager cannot manage webhooks (403)', async () => {
    const res = await api.get('/integrations/webhooks').catch((err) => err.response)
    expect(res.status).toBe(403)
  })

  it('a dry run writes nothing; the import creates the leads for the importer', async () => {
    const before = demo.db().leads.length
    const job = await upload('Name,Email\nAda Lovelace,ada@demo-import.test')
    await api.post(`/imports/${job._id}/apply`, { mapping, dryRun: true })
    expect(demo.db().leads).toHaveLength(before)

    const applied = await api.post(`/imports/${job._id}/apply`, { mapping })
    expect(applied.status).toBe(202)
    for (let i = 0; i < 3; i++) await api.get(`/imports/${job._id}`)
    const made = demo.db().leads.find((l) => l.email === 'ada@demo-import.test')
    expect(made?.ownerId).toBe(demo.db().users.find((u) => u.email === DEMO_ACCOUNTS.manager.email)._id)
  })

  it('the export escapes cells that start a formula', async () => {
    await api.post('/leads', { name: '=HYPERLINK("x")', email: 'f@demo-export.test' })
    const res = await api.get('/exports/leads', { responseType: 'text' })
    expect(res.data).toContain(`"'=HYPERLINK(""x"")"`)
  })
})
