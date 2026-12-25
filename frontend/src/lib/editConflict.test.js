// The pure parts of the stale-save rule.
import { describe, expect, it } from 'vitest'

import { changedFields, differences, isConflict, readable } from './editConflict.js'

describe('changedFields', () => {
  it('keeps what is dirty and different, and drops a field the record never had that the form shows as empty', () => {
    const values = { name: 'New', phone: '', companyId: 'c1' }
    const dirty = { name: true, phone: true, companyId: true }
    expect(changedFields(values, dirty, { name: 'Old', companyId: { _id: 'c1', name: 'Acme' } })).toEqual({
      name: 'New',
    })
  })
  it('keeps a field that was cleared', () => {
    expect(changedFields({ phone: '' }, { phone: true }, { phone: '555' })).toEqual({ phone: '' })
  })
})

describe('a list of references (the contacts of a deal)', () => {
  it('compares ids whether the record holds populated contacts or ids, in any order', () => {
    const stored = {
      contactIds: [
        { _id: 'c1', name: 'Ann' },
        { _id: 'c2', name: 'Bo' },
      ],
    }
    expect(changedFields({ contactIds: ['c2', 'c1'] }, { contactIds: true }, stored)).toEqual({})
    expect(changedFields({ contactIds: ['c1'] }, { contactIds: true }, stored)).toEqual({ contactIds: ['c1'] })
    expect(changedFields({ contactIds: [] }, { contactIds: true }, stored)).toEqual({ contactIds: [] })
  })
  it('names a colleague contacts in a conflict', () => {
    expect(differences({ contactIds: ['c1'] }, { contactIds: [{ _id: 'c2', name: 'Bo' }] })).toEqual([
      { field: 'contactIds', mine: 'c1', theirs: 'Bo' },
    ])
  })
})

describe('differences', () => {
  it('lists the fields that differ, with a colleague company by name', () => {
    expect(differences({ companyId: 'c2', name: 'A' }, { companyId: { _id: 'c1', name: 'Acme' }, name: 'A' })).toEqual([
      { field: 'companyId', mine: 'c2', theirs: 'Acme' },
    ])
  })
})

describe('readable and isConflict', () => {
  it('writes empty as (empty) and a date as a date', () => {
    expect(readable('phone', '')).toBe('(empty)')
    expect(readable('dueDate', '2026-10-01')).not.toBe('2026-10-01T00:00:00.000Z')
  })
  it('knows the stale-save answer', () => {
    expect(isConflict({ response: { status: 409, data: { error: { code: 'STALE_SAVE' } } } })).toBe(true)
    expect(isConflict({ response: { status: 409, data: { error: { code: 'CONFLICT' } } } })).toBe(false)
  })
})
