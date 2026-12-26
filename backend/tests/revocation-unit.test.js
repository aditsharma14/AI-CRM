// What the revocation set holds and how it is folded: the row a removal, a demotion and a password change write, the rows a
// reload reads (unexpired only, oldest first), what a note made during a reload adds, and when the set is read again.
// Written for the stage 7 mutation survivors of revocationService.js (sessions).
import mongoose from 'mongoose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import RevokedUser from '../src/models/RevokedUser.js'
import { isRevoked, noteRevoked, resetRevocationCache, revoke } from '../src/services/revocationService.js'

const oid = () => new mongoose.Types.ObjectId()
const fakeFind = (read) => {
  const chain = { sort: () => chain, maxTimeMS: () => chain, lean: read }
  return chain
}

beforeEach(() => resetRevocationCache())
afterEach(() => vi.restoreAllMocks())

describe('revoke writes the row of what happened', () => {
  it('a removal: no role and no version', async () => {
    const userId = oid()
    await revoke(userId, oid())
    const row = await RevokedUser.findOne({ userId }).lean()
    expect(row.role).toBeUndefined()
    expect(row.minVersion).toBeUndefined()
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now())
  })

  it('a demotion carries the new role, a password change the version', async () => {
    const a = oid()
    const b = oid()
    await revoke(a, oid(), { role: 'member' })
    await revoke(b, oid(), { minVersion: 4 })
    expect((await RevokedUser.findOne({ userId: a }).lean()).role).toBe('member')
    expect((await RevokedUser.findOne({ userId: b }).lean()).minVersion).toBe(4)
    expect((await RevokedUser.findOne({ userId: b }).lean()).role).toBeUndefined()
  })

  it('is written in the transaction it is given', async () => {
    const userId = oid()
    await expect(
      RevokedUser.db.transaction(async (session) => {
        await revoke(userId, oid(), { session })
        throw new Error('undo')
      }),
    ).rejects.toThrow('undo')
    expect(await RevokedUser.exists({ userId })).toBeFalsy()
  })
})

describe('a reload reads the rows', () => {
  it('ignores a row that has expired', async () => {
    const userId = oid()
    await RevokedUser.collection.insertOne({
      userId,
      orgId: oid(),
      createdAt: new Date(),
      expiresAt: new Date(Date.now() - 1000),
    })
    expect(await isRevoked(String(userId))).toBe(false)
  })

  it('folds rows oldest first: the newest role wins, whatever order they were stored in', async () => {
    const userId = oid()
    const orgId = oid()
    const expiresAt = new Date(Date.now() + 60000)
    // Stored newest first; folded by createdAt, so the newer 'manager' wins over the older 'member'.
    await RevokedUser.collection.insertOne({
      userId,
      orgId,
      role: 'manager',
      createdAt: new Date(Date.now() - 1000),
      expiresAt,
    })
    await RevokedUser.collection.insertOne({
      userId,
      orgId,
      role: 'member',
      createdAt: new Date(Date.now() - 5000),
      expiresAt,
    })
    expect(await isRevoked(String(userId), 'manager')).toBe(false)
    expect(await isRevoked(String(userId), 'member')).toBe(true)
  })

  it('a password change row refuses an older token and lets the new one in; a removal row refuses all', async () => {
    const changed = oid()
    const removed = oid()
    await revoke(changed, oid(), { minVersion: 3 })
    await revoke(removed, oid())
    expect(await isRevoked(String(changed), 'owner', 2)).toBe(true)
    expect(await isRevoked(String(changed), 'owner', 3)).toBe(false)
    expect(await isRevoked(String(removed), 'owner', 99)).toBe(true)
  })
})

describe('a note made while a reload is reading', () => {
  async function reloadWith(rows, notes) {
    let release
    vi.spyOn(RevokedUser, 'find').mockReturnValue(
      fakeFind(() => new Promise((resolve) => (release = () => resolve(rows)))),
    )
    const reading = isRevoked('probe')
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    notes()
    release()
    await reading
  }

  it('is added to what the database returned, and the rest of the database is kept', async () => {
    const gone = oid()
    const noted = oid()
    await reloadWith([{ userId: gone, createdAt: new Date() }], () => noteRevoked(noted))
    expect(await isRevoked(String(gone), 'owner')).toBe(true)
    expect(await isRevoked(String(noted), 'owner')).toBe(true)
  })

  it('a note that is not a removal, for someone the database does not know, is kept with the rest', async () => {
    const gone = oid()
    const demoted = oid()
    await reloadWith([{ userId: gone, createdAt: new Date() }], () => noteRevoked(demoted, { role: 'member' }))
    expect(await isRevoked(String(gone), 'owner')).toBe(true)
    expect(await isRevoked(String(demoted), 'admin')).toBe(true)
    expect(await isRevoked(String(demoted), 'member')).toBe(false)
  })

  it('does not undo a removal the database has, and keeps its role and version when the note has none', async () => {
    const removed = oid()
    const roled = oid()
    const versioned = oid()
    await reloadWith(
      [
        { userId: removed, createdAt: new Date() },
        { userId: roled, role: 'member', createdAt: new Date() },
        { userId: versioned, minVersion: 5, createdAt: new Date() },
      ],
      () => {
        noteRevoked(removed, { role: 'admin' })
        noteRevoked(roled, { minVersion: 1 })
        noteRevoked(versioned, { role: 'manager' })
      },
    )
    expect(await isRevoked(String(removed), 'admin', 9)).toBe(true)
    expect(await isRevoked(String(roled), 'member', 1)).toBe(false)
    expect(await isRevoked(String(roled), 'admin', 1)).toBe(true)
    expect(await isRevoked(String(versioned), 'manager', 4)).toBe(true)
    expect(await isRevoked(String(versioned), 'manager', 5)).toBe(false)
  })

  it('the higher token version wins, whichever side has it', async () => {
    const a = oid()
    const b = oid()
    await reloadWith(
      [
        { userId: a, minVersion: 5, createdAt: new Date() },
        { userId: b, minVersion: 1, createdAt: new Date() },
      ],
      () => {
        noteRevoked(a, { minVersion: 3 })
        noteRevoked(b, { minVersion: 4 })
      },
    )
    expect(await isRevoked(String(a), 'owner', 4)).toBe(true)
    expect(await isRevoked(String(a), 'owner', 5)).toBe(false)
    expect(await isRevoked(String(b), 'owner', 3)).toBe(true)
    expect(await isRevoked(String(b), 'owner', 4)).toBe(false)
  })
})

describe('when the set is read again', () => {
  it('not within 5 seconds, then again after', async () => {
    const find = vi.spyOn(RevokedUser, 'find').mockReturnValue(fakeFind(() => Promise.resolve([])))
    await isRevoked('x')
    await isRevoked('y')
    expect(find).toHaveBeenCalledTimes(1)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 6000)
    await isRevoked('z')
    expect(find).toHaveBeenCalledTimes(2)
  })
})
