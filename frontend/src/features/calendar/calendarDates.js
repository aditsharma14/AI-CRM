// Date helpers for the calendar page (split out of CalendarPage.jsx): local day keys, the month grid, datetime-local values.

// Local YYYY-MM-DD — deliberately not toISOString(), which converts to UTC
// and can shift a date across midnight for anyone not in UTC.
export const dateKey = (date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/** The 42 (6×7) day cells a month grid needs, starting on the Sunday on/before the 1st. */
export function buildMonthGrid(monthDate) {
  const firstOfMonth = new Date(monthDate.getFullYear(), monthDate.getMonth(), 1)
  const gridStart = new Date(firstOfMonth)
  gridStart.setDate(1 - firstOfMonth.getDay())
  return Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart)
    d.setDate(gridStart.getDate() + i)
    return d
  })
}

// <input type="datetime-local"> needs "YYYY-MM-DDTHH:mm" in local time.
export const toDateTimeLocal = (iso) => {
  if (!iso) return ''
  const d = new Date(iso)
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
