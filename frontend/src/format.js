// Jefferson stores Pacific wall-clock times as text in two shapes:
//   ours:     "12/09/2026, 21:29:23"   (firstSeen, releasedAt, lastUpdated)
//   county's: "12/9/2026 7:28 PM"      (bookingDate, offenseDate,
//             scheduledReleaseDate; dispositionDate is date only)
// toIso turns both into "2026-12-09T19:28:00" by reading the text, so nothing
// shifts with the viewer's time zone and every browser gets the same result.
export function toIso(raw) {
  if (!raw) return ''
  // Already converted ("2026-12-09" or "2026-12-09T19:28:00"): keep as is.
  const iso = String(raw).trim().match(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?)?$/)
  if (iso) return iso[0]
  const m = String(raw).trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}),?(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?$/i)
  if (!m) return ''
  const pad = n => String(n).padStart(2, '0')
  const date = `${m[3]}-${pad(m[1])}-${pad(m[2])}`
  if (m[4] === undefined) return date
  let h = parseInt(m[4], 10)
  if (m[7]) h = (h % 12) + (m[7].toUpperCase() === 'PM' ? 12 : 0)
  return `${date}T${pad(h)}:${m[5]}:${m[6] || '00'}`
}

export function formatDate(raw) {
  const t = toIso(raw)
  if (!t) return raw || ''
  const [y, m, d] = t.slice(0, 10).split('-')
  return `${m}/${d}/${y.slice(2)}`
}

export function formatTime(raw) {
  const t = toIso(raw)
  if (t.length < 16) return ''
  let h = parseInt(t.slice(11, 13), 10)
  const min = t.slice(14, 16)
  const ampm = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${h}:${min} ${ampm}`
}

export function formatDateTime(raw) {
  return raw ? `${formatDate(raw)} ${formatTime(raw)}`.trim() : ''
}

// Page-wide look for dates, matching the dateline at the top ("Wednesday,
// December 30, 2026"): the month is spelled out and times are 12-hour with no
// seconds. A stored date with no time shows without one.
const fromIso = t => new Date(t.length === 10 ? `${t}T00:00:00` : t)
const CLOCK = { hour: 'numeric', minute: '2-digit' }

export function prettyDateTime(raw) {
  const t = toIso(raw)
  if (!t) return raw || ''
  const d = fromIso(t)
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
  return t.length >= 16 ? `${day}, ${d.toLocaleTimeString('en-US', CLOCK)}` : day
}

// "Wednesday, December 30, 2026, 3:03 AM" for the last-updated line.
export function longDateTime(raw) {
  const t = toIso(raw)
  if (!t) return raw || ''
  const d = fromIso(t)
  const day = d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
  return t.length >= 16 ? `${day}, ${d.toLocaleTimeString('en-US', CLOCK)}` : day
}

// "Wednesday, December 9" (the year is added for other years).
export function dayHeading(raw) {
  const t = toIso(raw)
  if (!t) return 'Date unknown'
  const d = new Date(`${t.slice(0, 10)}T00:00:00`)
  if (isNaN(d)) return raw
  const opts = { weekday: 'long', month: 'long', day: 'numeric' }
  if (d.getFullYear() !== new Date().getFullYear()) opts.year = 'numeric'
  return d.toLocaleDateString('en-US', opts)
}

// Milliseconds between two stored times (both read as local wall-clock time).
export function msBetween(start, end) {
  const a = toIso(start), b = toIso(end)
  if (!a || !b) return null
  return new Date(b.length === 10 ? `${b}T00:00:00` : b) - new Date(a.length === 10 ? `${a}T00:00:00` : a)
}
