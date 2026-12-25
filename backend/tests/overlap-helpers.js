// Shared by the overlap tests: hold one request inside its transaction while another runs, so the order is the same every run.
import { vi } from 'vitest'

import { ActivityLog } from '../src/models/Logs.js'

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Holds the first audit-entry write (inside the save's transaction) until `release()`. */
export function holdFirstAuditWrite() {
  let release
  let reached
  const held = new Promise((r) => (release = r))
  const at = new Promise((r) => (reached = r))
  const original = ActivityLog.create.bind(ActivityLog)
  let first = true
  vi.spyOn(ActivityLog, 'create').mockImplementation(async (...args) => {
    if (first) {
      first = false
      reached()
      await held
    }
    return original(...args)
  })
  return { at, release }
}

/** Runs `save` held inside its transaction, then `other` against it, then lets `save` finish. Both answers come back. */
export async function overlap(save, other) {
  const gate = holdFirstAuditWrite()
  const saving = save().then((r) => r)
  const settledEarly = saving.then(() => 'settled')
  const first = await Promise.race([gate.at.then(() => 'held'), settledEarly])
  if (first !== 'held') throw new Error('the save finished without reaching its audit write')
  const racing = other().then((r) => r)
  await sleep(400)
  gate.release()
  const [a, b] = await Promise.all([saving, racing])
  return { a, b }
}
