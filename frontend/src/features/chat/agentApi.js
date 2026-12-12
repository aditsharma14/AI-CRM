// The agent's confirm cards: answer a proposed change. The confirm carries an Idempotency-Key, so a double click or a
// retry after a lost answer changes the record once (the server replays the stored answer).
import { api } from '../../api/client.js'

export const confirmAction = async (id) =>
  (
    await api.post(`/ai/agent/actions/${id}/confirm`, undefined, {
      headers: { 'Idempotency-Key': crypto.randomUUID() },
    })
  ).data.data
export const rejectAction = async (id) => (await api.post(`/ai/agent/actions/${id}/reject`)).data.data
