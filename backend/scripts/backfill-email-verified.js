// Confirms the addresses of accounts that were made before email verification existed. Those users have `isEmailVerified:
// false` only because the field was added later; with EMAIL_ENABLED=true they could not sign in. A registration made while
// verification was on always has `emailVerificationSentAt` (the time its link was mailed), so it is never touched here:
// it confirms itself with its link and password (ADR 0044). Run it before switching email on.
// Usage (from backend/): node scripts/backfill-email-verified.js           reports what would change (reads MONGO_URI from .env)
//                        node scripts/backfill-email-verified.js --apply   writes it; running it again changes nothing
import 'dotenv/config'

import { fileURLToPath } from 'node:url'

import mongoose from 'mongoose'

import User from '../src/models/User.js'

const LEGACY = { isEmailVerified: { $ne: true }, emailVerificationSentAt: { $exists: false } }

/**
 * @param {{ apply?: boolean }} [options] Without `apply` nothing is written.
 * @returns {Promise<{ apply: boolean, users: number }>} How many users have (dry run) or had (apply) an unconfirmed address from before email.
 */
export async function backfillEmailVerified({ apply = false } = {}) {
  const users = await User.collection.countDocuments(LEGACY)
  if (apply && users) await User.collection.updateMany(LEGACY, { $set: { isEmailVerified: true } })
  return { apply, users }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await mongoose.connect(process.env.MONGO_URI, { autoIndex: false })
  const apply = process.argv.includes('--apply')
  const { users } = await backfillEmailVerified({ apply })
  if (!users) console.log('no account is waiting on a confirmation from before email was switched on')
  else if (apply) console.log(`confirmed the address of ${users} account(s) made before email verification`)
  else console.log(`dry run: ${users} account(s) would change. Run with --apply to make the change.`)
  await mongoose.disconnect()
}
