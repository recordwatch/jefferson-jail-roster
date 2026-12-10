import { useState } from 'react'
import { displayName } from '../names'
import { formatDate, formatDateTime, msBetween } from '../format'

function calcTimeHeld(start, end) {
  const ms = msBetween(start, end)
  if (!(ms > 0)) return null
  const totalMins = Math.floor(ms / 60000)
  const days  = Math.floor(totalMins / 1440)
  const hours = Math.floor((totalMins % 1440) / 60)
  const mins  = totalMins % 60
  if (days > 0)  return `${days}d ${hours}h ${mins}m`
  if (hours > 0) return `${hours}h ${mins}m`
  return `${mins}m`
}

// One person as a ruled row that opens to show details, as on Mason's roster
// page. Same fields as before; only the layout changed.
export default function BookingCard({ entry }) {
  // Details are only built once a row is opened (the Released page is long).
  const [open, setOpen] = useState(false)

  const isReleased = entry.status === 'released'
  // Clallam publishes real booking/release timestamps on every record (not just
  // ones we happened to see get booked), so time-held is computed from those
  // rather than our own firstSeen scrape timestamp.
  const timeHeld = isReleased ? calcTimeHeld(entry.bookingDate, entry.releasedAt) : null

  return (
    <details className="inmate-row" onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>
        <span className="inmate-name">{displayName(entry.name)}</span>
        <span className="inmate-meta">
          {timeHeld && <span className="inmate-held">Held {timeHeld}</span>}
          <span className="inmate-time">Booked {formatDateTime(entry.bookingDate || entry.firstSeen)}</span>
          <span className={`tag ${isReleased ? 'tag-released' : 'tag-custody'}`}>
            {isReleased ? 'Released' : 'In Custody'}
          </span>
        </span>
        <svg className="chevron" aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6"/></svg>
      </summary>

      {open && <div className="inmate-details">
        <div className="detail-row">
          <span className="detail-label">Booking</span>
          <span className="detail-value">#{entry.bookingNumber} · Subject #{entry.subjectNumber}</span>
        </div>
        {(entry.age || entry.gender) && (
          <div className="detail-row">
            <span className="detail-label">Person</span>
            <span className="detail-value">{entry.age && `Age ${entry.age}`}{entry.age && entry.gender && ', '}{entry.gender}</span>
          </div>
        )}
        {!isReleased && entry.housingFacility && (
          <div className="detail-row">
            <span className="detail-label">Housing</span>
            <span className="detail-value">{entry.housingFacility}</span>
          </div>
        )}
        {entry.bookingAgency && (
          <div className="detail-row">
            <span className="detail-label">Booking origin</span>
            <span className="detail-value">{entry.bookingAgency}</span>
          </div>
        )}
        {isReleased && entry.releasedAt && (
          <div className="detail-row">
            <span className="detail-label">Released</span>
            <span className="detail-value">
              {formatDateTime(entry.releasedAt)}
              {timeHeld && <span className="inmate-held"> · Time held: {timeHeld}</span>}
            </span>
          </div>
        )}
        {!isReleased && entry.scheduledReleaseDate && (
          <div className="detail-row">
            <span className="detail-label">Scheduled release</span>
            <span className="detail-value">{formatDateTime(entry.scheduledReleaseDate)}</span>
          </div>
        )}
        {entry.totalBondAmount && entry.totalBondAmount !== '$0.00' && (
          <div className="detail-row">
            <span className="detail-label">Total bond</span>
            <span className="detail-value">
              {entry.totalBondAmount}{entry.totalBailAmount && entry.totalBailAmount !== entry.totalBondAmount && ` · Total bail: ${entry.totalBailAmount}`}
            </span>
          </div>
        )}

        {entry.charges && entry.charges.length > 0 ? (
          <div className="charges">
            <h4 className="detail-label">Charges ({entry.charges.length})</h4>
            {entry.charges.map((c, i) => (
              <div key={i} className="charge-row">
                <div className="charge-violation">{c.charge || 'Charge pending'}</div>
                {c.court && (
                  <div className="charge-sub">{c.court}{c.causeNumber && ` — Docket #${c.causeNumber}`}</div>
                )}
                {c.offenseDate && <div className="charge-sub">Offense date: {formatDateTime(c.offenseDate)}</div>}
                {c.arrestAgency && <div className="charge-sub">Arresting agency: {c.arrestAgency}</div>}
                {c.attemptCommit && <div className="charge-sub">{c.attemptCommit}</div>}
                {c.bail && <div className="charge-sub">Bail: {c.bail}{c.bondType && ` (${c.bondType})`}</div>}
                {c.disposition ? (
                  <div className="charge-sub charge-disposition">Disposition: {c.disposition}{c.dispositionDate && ` — ${formatDate(c.dispositionDate)}`}</div>
                ) : (
                  <div className="charge-sub charge-disposition">Disposition: pending</div>
                )}
              </div>
            ))}
          </div>
        ) : (
          <div className="charges">
            <h4 className="detail-label">Charges</h4>
            <div className="charge-row charge-sub">Not yet available — check back shortly.</div>
          </div>
        )}
      </div>}
    </details>
  )
}
