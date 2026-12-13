// @ts-check
// CSV in and out. Reading is RFC 4180 (quotes, doubled quotes, newlines inside quotes, CRLF) after dropping a UTF-8 byte
// order mark. Writing escapes spreadsheet formulas: a cell that starts with = + - @ tab or CR would be run by Excel or
// Sheets as a formula, so it gets a leading apostrophe (OWASP's "CSV injection" fix).

/**
 * @param {string} text
 * @param {{ maxRows?: number }} [options] Rows allowed, header included.
 * @returns {string[][]} Rows of cells; blank lines are skipped.
 * @throws {Error} A quote is never closed, or there are more rows than allowed.
 */
export function parseCsv(text, { maxRows = Infinity } = {}) {
  const input = text.startsWith('﻿') ? text.slice(1) : text
  /** @type {string[][]} */
  const rows = []
  /** @type {string[]} */
  let row = []
  let cell = ''
  let quoted = false
  let touched = false

  const endRow = () => {
    row.push(cell)
    if (row.length > 1 || row[0] !== '' || touched) rows.push(row)
    if (rows.length > maxRows) throw new Error(`The file has more than ${maxRows} rows.`)
    row = []
    cell = ''
    touched = false
  }

  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          cell += '"'
          i += 1
        } else quoted = false
      } else cell += ch
    } else if (ch === '"' && cell === '') {
      quoted = true
      touched = true
    } else if (ch === ',') {
      row.push(cell)
      cell = ''
      touched = true
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1
      endRow()
    } else cell += ch
  }
  if (quoted) throw new Error('A quote is opened and never closed.')
  if (cell !== '' || row.length > 0 || touched) endRow()
  return rows
}

const FORMULA_STARTS = ['=', '+', '-', '@', '\t', '\r']

/**
 * One value as CSV text, formulas defused. Quoting is csvLine's job.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeCell(value) {
  if (value === null || value === undefined) return ''
  const text = value instanceof Date ? value.toISOString() : Array.isArray(value) ? value.join(';') : String(value)
  return FORMULA_STARTS.some((c) => text.startsWith(c)) && typeof value !== 'number' ? `'${text}` : text
}

/**
 * @param {unknown[]} values
 * @returns {string} One CSV record, quoted where needed, ending in CRLF.
 */
export function csvLine(values) {
  return (
    values
      .map((v) => {
        const cell = escapeCell(v)
        return /[",\n\r]|^\uFEFF/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
      })
      .join(',') + '\r\n'
  )
}
