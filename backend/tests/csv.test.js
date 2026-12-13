// The CSV reader and writer (src/utils/csv.js): RFC 4180 reading, BOM, and the formula-injection escape on the way out.
import { describe, expect, it } from 'vitest'

import { csvLine, escapeCell, parseCsv } from '../src/utils/csv.js'

describe('parseCsv', () => {
  it('reads rows, quoted commas, doubled quotes, embedded newlines and CRLF', () => {
    const text = 'name,note\r\n"Smith, Jo","said ""hi"""\r\n"two\nlines",x\r\n'
    expect(parseCsv(text)).toEqual([
      ['name', 'note'],
      ['Smith, Jo', 'said "hi"'],
      ['two\nlines', 'x'],
    ])
  })

  it('strips a UTF-8 byte order mark', () => {
    expect(parseCsv('﻿name,email\nA,a@x.test')[0]).toEqual(['name', 'email'])
  })

  it('keeps empty cells and a last line without a newline; skips blank lines', () => {
    expect(parseCsv('a,b,c\n1,,3\n\n4,5,6')).toEqual([
      ['a', 'b', 'c'],
      ['1', '', '3'],
      ['4', '5', '6'],
    ])
  })

  it('refuses an unterminated quote', () => {
    expect(() => parseCsv('a,b\n"oops,1')).toThrow(/quote/i)
  })

  it('stops at the row limit instead of reading on', () => {
    expect(() => parseCsv('a\n1\n2\n3', { maxRows: 2 })).toThrow(/rows/i)
  })
})

describe('escapeCell: formula injection', () => {
  it.each(['=1+1', '+1', '-1', '@SUM(A1)', '\tx', '\rx', '=HYPERLINK("http://evil","x")'])(
    'defuses %j by prefixing an apostrophe',
    (value) => {
      expect(escapeCell(value).startsWith("'")).toBe(true)
    },
  )

  it('leaves ordinary text, numbers, and a minus or plus inside the text alone', () => {
    expect(escapeCell('Acme Inc')).toBe('Acme Inc')
    expect(escapeCell('a=b')).toBe('a=b')
    expect(escapeCell('x-ray')).toBe('x-ray')
    expect(escapeCell(42)).toBe('42')
    expect(escapeCell(null)).toBe('')
    expect(escapeCell(undefined)).toBe('')
  })

  it('quotes what needs it, after the formula escape', () => {
    expect(csvLine(['a,b', 'say "x"', 'two\nlines', '=cmd|calc'])).toBe(
      '"a,b","say ""x""","two\nlines",\'=cmd|calc\r\n',
    )
  })

  it('dates become ISO text and arrays join with semicolons', () => {
    expect(escapeCell(new Date('2026-01-02T03:04:05Z'))).toBe('2026-01-02T03:04:05.000Z')
    expect(escapeCell(['a', 'b'])).toBe('a;b')
  })
})

describe('csvLine and parseCsv: a cell that starts with U+FEFF', () => {
  it('survives a round trip as the first cell of a file (found by the property test: it was read back as a byte order mark and dropped)', () => {
    const text = csvLine(['﻿name', 'x']) + csvLine(['a', 'b'])
    expect(parseCsv(text)).toEqual([
      ['﻿name', 'x'],
      ['a', 'b'],
    ])
  })
})
