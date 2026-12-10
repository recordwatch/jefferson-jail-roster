import { dayHeading, formatTime, msBetween, toIso } from '../format'
import { displayName } from '../names'

function calculateTimeServed(booked, released) {
  const diffMs = msBetween(booked, released)
  if (!(diffMs > 0)) return null
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24))
  const diffHours = Math.floor((diffMs % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60))
  const diffMins = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60))
  return `${diffDays}d${diffHours}h${diffMins}m`
}

// One section per day, newest first. Each person appears once: under
// RELEASED on their release day if released, else under BOOKED.
export default function HistoryLog({ entries, search = '' }) {
  const q = search.toLowerCase()
  const filtered = q ? entries.filter(e => e.name?.toLowerCase().includes(q)) : entries

  if (filtered.length === 0) {
    return <div className="empty">No records match your search.</div>
  }

  const days = {}
  const dayOf = key => (days[key] ||= { booked: [], released: [] })
  for (const e of filtered) {
    if (e.releasedAt) dayOf(toIso(e.releasedAt).slice(0, 10)).released.push(e)
    else dayOf(toIso(e.bookingDate || e.firstSeen).slice(0, 10)).booked.push(e)
  }
  const sortedDays = Object.keys(days).sort().reverse()

  return (
    <div className="history-log">
      {sortedDays.map(key => {
        const { booked, released } = days[key]
        return (
          <section key={key} className="history-day">
            <h2 className="date-label serif">{dayHeading(key)}</h2>

            {booked.length > 0 && (
              <div className="history-section">
                <h3 className="section-label">Booked · {booked.length}</h3>
                <ul className="history-list">
                  {booked.map(entry => (
                    <li key={entry.idnum} className="history-item">
                      <span className="inmate-name">{displayName(entry.name)}</span>
                      <span className="history-meta">
                        Booked: {formatTime(entry.bookingDate || entry.firstSeen)}
                        {entry.charges && entry.charges.length > 0 && (
                          <span className="history-charges">Charges: {entry.charges.map(c => c.charge).filter(Boolean).join(', ')}</span>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {released.length > 0 && (
              <div className="history-section">
                <h3 className="section-label released">Released · {released.length}</h3>
                <ul className="history-list">
                  {released.map(entry => {
                    const timeServed = calculateTimeServed(entry.bookingDate || entry.firstSeen, entry.releasedAt)
                    return (
                      <li key={entry.idnum} className="history-item">
                        <span className="inmate-name">{displayName(entry.name)}</span>
                        <span className="history-meta">
                          Released: {formatTime(entry.releasedAt)}
                          {timeServed && <span className="history-time-served"> · Time served: {timeServed}</span>}
                          {entry.charges && entry.charges.length > 0 && (
                            <span className="history-charges">Charges: {entry.charges.map(c => c.charge).filter(Boolean).join(', ')}</span>
                          )}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              </div>
            )}
          </section>
        )
      })}
    </div>
  )
}
