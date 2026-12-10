import { useState, useEffect, useMemo } from 'react'
import HBarList from './HBarList'
import { computeStats } from '../statsUtils'
import { displayName } from '../names'

const TABS = ['Summary', 'Trends', 'Crime Types', 'Bail & Release', 'Agencies', 'Detention', 'Recidivism']

function fmtMoney(n) {
  if (n === null || n === undefined) return '—'
  return `$${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`
}

function fmtDays(n) {
  if (n === null || n === undefined) return '—'
  return `${n.toFixed(1)}d`
}

// Summary numbers in the ledger card, as on Mason's stats page.
function Ledger({ children }) {
  return <div className="ledger-card"><table className="ledger"><tbody>{children}</tbody></table></div>
}

function LedgerRow({ num, label, sub, gold }) {
  return (
    <tr>
      <th scope="row">{label}{sub && <span>{sub}</span>}</th>
      <td className={gold ? 'serif gold' : 'serif'}>{num}</td>
    </tr>
  )
}

function SummaryTab({ stats }) {
  const t = stats.totals
  return (
    <Ledger>
      <LedgerRow num={t.totalBookings} label="Total Bookings" />
      <LedgerRow num={t.inCustody} label="In Custody" gold />
      <LedgerRow num={t.released} label="Releases Tracked" />
      <LedgerRow num={fmtDays(t.avgStayDays)} label="Avg Stay" sub={`median ${fmtDays(t.medianStayDays)}`} />
      <LedgerRow num={t.avgCharges?.toFixed(1) ?? '—'} label="Avg Charges / Booking" sub={`median ${t.medianCharges ?? '—'}, max ${t.maxCharges}`} />
      <LedgerRow num={`${t.pctReleasedWithBail.toFixed(1)}%`} label="Released w/ Bail Set" sub={`${t.releasedWithBailCount} of ${t.released}`} />
    </Ledger>
  )
}

function TrendsTab({ stats }) {
  return (
    <div>
      <div className="stats-section-title">Bookings by Day of Week</div>
      <div className="stats-card-note">By actual booking timestamp, not when our scraper first saw the entry.</div>
      <HBarList items={stats.trends.byWeekday} />
    </div>
  )
}

function CrimeTypesTab({ stats }) {
  const { categories, severities, topOffenses } = stats.crimeTypes
  return (
    <div>
      <div className="stats-section-title">Crime Categories</div>
      <div className="stats-card-note">Broad category per booking (deduped) — one booking can appear in multiple categories.</div>
      <HBarList items={categories} />

      <div className="stats-section-title">Charge Severity</div>
      <div className="stats-card-note">Best-effort classification per individual charge instance, inferred from charge text (WA statute tiers). Not authoritative.</div>
      <HBarList items={severities} />

      <div className="stats-section-title">Most Common Charges</div>
      <div className="stats-card-note">Raw charge text as booked (the county roster doesn't normalize charge names).</div>
      <HBarList items={topOffenses} />
    </div>
  )
}

function BailTab({ stats }) {
  const b = stats.bail
  return (
    <div>
      <Ledger>
        <LedgerRow num={fmtMoney(b.median)} label="Median Bail" />
        <LedgerRow num={fmtMoney(Math.round(b.mean || 0))} label="Mean Bail" />
        <LedgerRow num={fmtMoney(b.max)} label="Max Bail" />
        <LedgerRow num={b.n} label="Charges w/ Bail Set" />
      </Ledger>
      <div className="stats-section-title">Median Bail by Charge Category</div>
      <div className="stats-card-note">Bail parsed from the appearance-bond amount on each charge (cash alternative excluded).</div>
      <table className="stats-table">
        <thead><tr><th>Category</th><th>Median</th><th>Mean</th><th>n</th></tr></thead>
        <tbody>
          {b.byCategory.map(row => (
            <tr key={row.category}>
              <td>{row.category}</td>
              <td>{fmtMoney(row.median)}</td>
              <td>{fmtMoney(Math.round(row.mean))}</td>
              <td>{row.n}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function AgenciesTab({ stats }) {
  return (
    <div>
      <div className="stats-card-note">Charge count per arresting agency — one arrest can carry multiple charges.</div>
      <HBarList items={stats.agencies.map(a => ({ name: a.agency, count: a.chargeCount }))} />
      {stats.agencies.map(a => (
        <div className="agency-block" key={a.agency}>
          <div className="agency-name">{a.agency}</div>
          <div className="agency-meta">{a.chargeCount} charge{a.chargeCount !== 1 ? 's' : ''}</div>
          <ul className="agency-top-charges">
            {a.topCharges.map(c => <li key={c.name}>{c.name} — {c.count}</li>)}
          </ul>
        </div>
      ))}
    </div>
  )
}

function DetentionTab({ stats }) {
  return (
    <div>
      <div className="stats-card-note">Released bookings only, ≥2 data points per category. Sorted by average days.</div>
      <table className="stats-table">
        <thead><tr><th>Category</th><th>Avg Days</th><th>Median Days</th><th>n</th></tr></thead>
        <tbody>
          {stats.detention.map(row => (
            <tr key={row.category}>
              <td>{row.category}</td>
              <td>{fmtDays(row.avgDays)}</td>
              <td>{fmtDays(row.medianDays)}</td>
              <td>{row.n}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {stats.detention.length === 0 && <div className="empty">Not enough released bookings yet to break this down by category.</div>}
    </div>
  )
}

function RecidivismTab({ stats }) {
  const r = stats.recidivism
  return (
    <div>
      <Ledger>
        <LedgerRow num={`${r.repeatRate.toFixed(1)}%`} label="Repeat Rate" />
        <LedgerRow num={r.repeatCount} label="Repeat Individuals" />
        <LedgerRow num={r.distinctCount} label="Unique Individuals Tracked" />
      </Ledger>
      <div className="stats-section-title">Repeat Bookers</div>
      {r.topRepeaters.length === 0 ? (
        <div className="empty">No repeat bookings tracked yet — this is a brand-new monitor, so give it time.</div>
      ) : (
        <table className="stats-table">
          <thead><tr><th>Name</th><th>Bookings</th></tr></thead>
          <tbody>
            {r.topRepeaters.map(p => <tr key={p.name}><td>{displayName(p.name)}</td><td>{p.count}</td></tr>)}
          </tbody>
        </table>
      )}
    </div>
  )
}

export default function StatsPage() {
  const [log, setLog] = useState(null)
  const [tab, setTab] = useState('Summary')

  useEffect(() => {
    fetch('./data/change_log.json').then(r => r.json()).then(setLog)
  }, [])

  const stats = useMemo(() => (log ? computeStats(log) : null), [log])

  return (
    <div className="stats-page">
      <section className="lede" aria-label="Statistics"><p className="serif">Statistics</p></section>
      {!stats ? (
        <div className="loading">Crunching numbers...</div>
      ) : (
        <>
          <div className="deep-tabs stats-tabs" role="group" aria-label="Statistics sections">
            {TABS.map(t => (
              <button key={t} className={tab === t ? 'active' : ''} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>
            ))}
          </div>
          <div className="stats-panel">
            {tab === 'Summary' && <SummaryTab stats={stats} />}
            {tab === 'Trends' && <TrendsTab stats={stats} />}
            {tab === 'Crime Types' && <CrimeTypesTab stats={stats} />}
            {tab === 'Bail & Release' && <BailTab stats={stats} />}
            {tab === 'Agencies' && <AgenciesTab stats={stats} />}
            {tab === 'Detention' && <DetentionTab stats={stats} />}
            {tab === 'Recidivism' && <RecidivismTab stats={stats} />}
          </div>
        </>
      )}
    </div>
  )
}
