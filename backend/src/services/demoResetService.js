// @ts-check
// The demo's nightly reset (ADR 0032): at 03:00 India time (21:30 UTC) the worker runs the seed with `reset`, so whatever
// visitors changed is gone by morning. Once per slot across any number of workers: a lease in MongoDB decides who runs it.
import { env } from '../config/index.js'
import SystemJob from '../models/SystemJob.js'
import { seedDemo } from './demoSeedService.js'

const JOB_ID = 'demo-reset'
const SLOT_UTC_HOUR = 21
const SLOT_UTC_MINUTE = 30
const LEASE_MS = 15 * 60_000
const CHECK_EVERY_MS = 60_000

/**
 * The latest reset slot at or before `now`: 21:30 UTC (03:00 IST).
 * @param {Date} now
 * @returns {Date}
 */
export function lastResetDue(now) {
  const slot = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), SLOT_UTC_HOUR, SLOT_UTC_MINUTE),
  )
  return slot.getTime() <= now.getTime() ? slot : new Date(slot.getTime() - 86_400_000)
}

/**
 * Runs the reset if a slot has passed since the last one. The first call on a database that has never run it only records
 * the current slot, so starting a worker never wipes data by itself.
 * @param {{ now?: Date, run?: () => Promise<unknown> }} [options]
 * @returns {Promise<'off' | 'not-due' | 'ran'>}
 * @throws The reset's own error: the slot stays undone and the next call tries again.
 */
export async function runDemoResetIfDue({ now = new Date(), run = () => seedDemo({ reset: true }) } = {}) {
  if (!env.demoMode || !env.demoNightlyReset) return 'off'
  const slot = lastResetDue(now)
  // First ever call: record the slot as done (an insert that loses a race is fine: someone else recorded it).
  await SystemJob.updateOne({ _id: JOB_ID }, { $setOnInsert: { doneForSlot: slot } }, { upsert: true }).catch((err) => {
    if (err?.code !== 11000) throw err
  })
  // Claim: the slot is not done yet and nobody holds a live lease. One atomic update, so exactly one caller gets it.
  const claimed = await SystemJob.findOneAndUpdate(
    {
      _id: JOB_ID,
      doneForSlot: { $lt: slot },
      $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: null }, { leaseUntil: { $lt: now } }],
    },
    { $set: { leaseUntil: new Date(now.getTime() + LEASE_MS) } },
    { returnDocument: 'after' },
  )
  if (!claimed) return 'not-due'
  try {
    await run()
  } catch (err) {
    await SystemJob.updateOne({ _id: JOB_ID }, { $unset: { leaseUntil: 1 } })
    throw err
  }
  await SystemJob.updateOne({ _id: JOB_ID }, { $set: { doneForSlot: slot }, $unset: { leaseUntil: 1 } })
  return 'ran'
}

/**
 * Checks once a minute from the worker. Errors are logged, never thrown: a failed night is retried the next minute.
 * @param {{ log: { info: (o: object, m: string) => void, error: (o: object, m: string) => void }, onBeat?: () => void }} options
 * @returns {{ stop: () => Promise<void> }}
 */
export function startDemoReset({ log, onBeat }) {
  let busy = Promise.resolve()
  const timer = setInterval(() => {
    onBeat?.()
    busy = busy.then(async () => {
      try {
        if ((await runDemoResetIfDue()) === 'ran') log.info({}, 'demo data reset')
      } catch (err) {
        log.error({ err }, 'demo reset failed; will retry')
      }
    })
  }, CHECK_EVERY_MS)
  timer.unref()
  return {
    stop: async () => {
      clearInterval(timer)
      await busy
    },
  }
}
