// The demo logs every CRM mutation, with the API's messages (backend/tests/audit-atomic.test.js): "Recent activity" on
// the demo Dashboard reads the same as on the real one.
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

/** The messages logged about one record, oldest first. */
const logged = (id) =>
  demo
    .db()
    .logs.filter((l) => l.entityId === id)
    .map((l) => [l.action, l.message])

describe('demo audit log', () => {
  it('deal: move-stage with fields moves and updates in one call, and a refused field changes nothing', async () => {
    const { _id } = (await api.post('/deals', { title: 'Pilot', value: 10 })).data.data
    const stages = (await api.get('/org/pipeline-stages')).data.data
    const to = stages[1].key
    const bad = await api
      .patch(`/deals/${_id}/move-stage`, { stageKey: to, fields: { value: -1 } })
      .catch((e) => e.response)
    expect(bad.status).toBe(400)
    expect((await api.get(`/deals/${_id}`)).data.data.stageKey).toBe(stages[0].key)

    const res = await api.patch(`/deals/${_id}/move-stage`, { stageKey: to, fields: { title: 'Pilot 2', value: 20 } })
    expect(res.data.data).toMatchObject({ title: 'Pilot 2', value: 20, stageKey: to })
    expect(logged(_id).map(([action]) => action)).toEqual(['create', 'move-stage', 'update'])
  })

  it('activity: create, update, toggle, reopen and delete are each logged once', async () => {
    const { _id } = (await api.post('/activities', { type: 'task', title: 'Call back' })).data.data
    await api.patch(`/activities/${_id}`, { title: 'Call back today' })
    await api.patch(`/activities/${_id}/toggle-status`)
    await api.patch(`/activities/${_id}/toggle-status`)
    await api.delete(`/activities/${_id}`)
    expect(logged(_id)).toEqual([
      ['create', 'Created task "Call back"'],
      ['update', 'Updated task "Call back today"'],
      ['toggle', 'Marked task "Call back today" as done'],
      ['toggle', 'Reopened task "Call back today"'],
      ['delete', 'Deleted task "Call back today"'],
    ])
  })

  it('note: create, update and delete are logged with what the note is on', async () => {
    const lead = (await api.post('/leads', { name: 'Noted lead' })).data.data
    const { _id } = (await api.post('/notes', { entityType: 'lead', entityId: lead._id, body: 'Rang twice' })).data.data
    await api.patch(`/notes/${_id}`, { body: 'Rang three times' })
    await api.delete(`/notes/${_id}`)
    expect(logged(_id)).toEqual([
      ['create', 'Created note "Rang twice" on a lead'],
      ['update', 'Updated note "Rang three times" on a lead'],
      ['delete', 'Deleted note "Rang three times" on a lead'],
    ])
  })

  it.each([
    ['contacts', 'contact', { name: 'Asha' }, { name: 'Asha Rao' }],
    ['companies', 'company', { name: 'Acme' }, { name: 'Acme Ltd' }],
  ])('%s: create, update and delete are logged', async (path, noun, createBody, updateBody) => {
    const { _id } = (await api.post(`/${path}`, createBody)).data.data
    await api.patch(`/${path}/${_id}`, updateBody)
    await api.delete(`/${path}/${_id}`)
    expect(logged(_id)).toEqual([
      ['create', `Created ${noun} "${createBody.name}"`],
      ['update', `Updated ${noun} "${updateBody.name}"`],
      ['delete', `Deleted ${noun} "${updateBody.name}"`],
    ])
  })
})
