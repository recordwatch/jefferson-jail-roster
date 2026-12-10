import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { fetchRosterList, fetchInmateDetail } from './scrapers/jefferson.js';
import { nowPST, sleep } from './utils.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// DATA_DIR lets tests run the real scraper against a throwaway folder.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const ROSTER_FILE = path.join(DATA_DIR, 'roster.json'); // bookingNumber -> entry
const LOG_FILE    = path.join(DATA_DIR, 'change_log.json');
const STATUS_FILE = path.join(DATA_DIR, 'status.json');

const REQUEST_GAP_MS = 150;

// A file that's there but won't parse always stops the run. A missing file
// stops it too, unless ALLOW_FRESH_START=1 (first run or a deliberate
// rebuild). Falling back to {} / [] in either case would overwrite all history
// on the next write (before 2026-12-10 a corrupt file did exactly that,
// silently; a missing file still did until the fresh-start switch was added).
function readJSON(file, fallback) {
  if (!fs.existsSync(file)) {
    if (process.env.ALLOW_FRESH_START === '1') {
      console.log(`${path.basename(file)} not found; starting fresh (ALLOW_FRESH_START=1).`);
      return fallback;
    }
    console.error(`${path.basename(file)} is missing: stopping so history isn't overwritten. For a first run or a deliberate rebuild, run the workflow by hand with allow_fresh_start checked (ALLOW_FRESH_START=1).`);
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    console.error(`Could not parse ${path.basename(file)} (${err.message}) — stopping so history isn't overwritten.`);
    process.exit(1);
  }
}

function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data));
}

function buildEntry(detail, booking, row, existing, now) {
  return {
    idnum: booking.bookingNumber,
    bookingNumber: booking.bookingNumber,
    detailId: row.detailId,
    subjectNumber: detail.subjectNumber,
    name: detail.name,
    age: detail.age,
    gender: detail.gender,
    status: 'in_custody',
    firstSeen: existing?.firstSeen || now,
    bookingDate: booking.bookingDate,
    releasedAt: null,
    releaseSource: null,
    scheduledReleaseDate: booking.scheduledReleaseDate || null,
    housingFacility: booking.housingFacility || null,
    bookingAgency: booking.bookingOrigin || null,
    totalBondAmount: booking.totalBondAmount || null,
    totalBailAmount: booking.totalBailAmount || null,
    bonds: booking.bonds,
    charges: booking.charges,
    hasDetail: true,
    ...(existing?.releaseReversals ? { releaseReversals: existing.releaseReversals } : {}),
  };
}

// Every release here is the moment this monitor noticed the booking gone:
// the site publishes no release time. Older releases (before 2026-12-10) got
// no label; fill it in. Only fills a missing label.
function labelReleaseSources(roster, log) {
  for (const e of [...Object.values(roster), ...log]) {
    if (e.status === 'released' && e.releasedAt && !e.releaseSource) e.releaseSource = 'detected';
  }
}

async function run() {
  console.log(`[${nowPST()}] Running Jefferson County scrape...`);

  let roster = readJSON(ROSTER_FILE, {});
  let log    = readJSON(LOG_FILE, []);

  let rows;
  try {
    rows = await fetchRosterList();
  } catch (err) {
    console.error('Roster list fetch failed:', err.message);
    process.exit(1);
  }

  // Zero rows means the page didn't load or its layout changed. It used to
  // exit 0, which counted as a successful scrape, so a layout change would
  // have gone unnoticed forever. Now it fails, and the 24-hour health rule
  // decides when to alert.
  if (rows.length === 0) {
    console.error('Got 0 rows — the list is empty or its layout changed. Nothing written.');
    process.exit(1);
  }
  console.log(`  ${rows.length} currently-booked subject(s) on the roster`);

  const now = nowPST();
  const seenBookingNumbers = new Set();
  const listedPeople = new Set(rows.map(r => r.detailId));
  const failedPeople = new Set();
  let newBookings = 0, dispositionUpdates = 0, fetchErrors = 0;

  // Small county, small result set — this site only ever shows current
  // custody anyway, so there's no benefit to Clallam-style incremental
  // skipping. Every currently-listed subject gets a fresh detail fetch every
  // run, both to catch disposition updates while someone's still in custody
  // and because it's the only way to keep charge data current at all.
  for (const row of rows) {
    let detail;
    try {
      detail = await fetchInmateDetail(row.detailId);
      await sleep(REQUEST_GAP_MS);
    } catch (err) {
      console.error(`  Detail fetch failed for ${row.name} (${row.detailId}): ${err.message}`);
      fetchErrors++;
      failedPeople.add(row.detailId);
      continue;
    }

    for (const booking of detail.bookings) {
      seenBookingNumbers.add(booking.bookingNumber);
      const existing = roster[booking.bookingNumber];
      const entry = buildEntry(detail, booking, row, existing, now);

      // Marked released, but listed again: undo the release, and keep what
      // was undone instead of erasing it.
      if (existing?.status === 'released') {
        console.log(`  REAPPEARED: ${entry.name} (${entry.bookingNumber}), released at ${existing.releasedAt}`);
        entry.releaseReversals = [...(existing.releaseReversals || []), {
          releasedAt: existing.releasedAt, releaseSource: existing.releaseSource || 'detected', reversedAt: now,
        }];
      }

      if (!existing) {
        console.log(`  NEW BOOKING: ${entry.name} (${entry.bookingNumber})`);
        newBookings++;
        log.unshift(entry);
      } else {
        const prevDispositions = JSON.stringify((existing.charges || []).map(c => c.disposition));
        const nextDispositions = JSON.stringify((entry.charges || []).map(c => c.disposition));
        if (prevDispositions !== nextDispositions) {
          console.log(`  DISPOSITION UPDATE: ${entry.name} (${entry.bookingNumber})`);
          dispositionUpdates++;
        }

        const logEntry = log.find(e => e.idnum === booking.bookingNumber);
        if (logEntry) Object.assign(logEntry, entry);
        else log.unshift(entry);
      }

      roster[booking.bookingNumber] = entry;
    }
  }

  // Every detail page failed: the site is half down. Nothing useful to save,
  // and the run should count as a failure.
  if (fetchErrors === rows.length) {
    console.error(`All ${rows.length} detail pages failed. Nothing written.`);
    process.exit(1);
  }

  // This site exposes no release date at all — a booking that was in
  // custody last run but isn't on today's list is the only signal we get,
  // so status/releasedAt here are scrape-time approximations, not the real
  // release timestamp (unlike Clallam, which reads it straight off the page).
  //
  // A booking is released only on positive evidence: the person is gone from
  // the list, or their detail page loaded and no longer shows that booking
  // (a rebooking). If their page failed this run, the booking is kept as it
  // was. Before 2026-12-10 a single timed-out page released that person.
  // There's deliberately no percentage check: real Monday releases after
  // weekend bookings reach ~40% of this ~20-person jail (8 of 21 on
  // 2026-10-19), so the failure modes are handled directly instead (empty
  // list, changed headers, failed pages).
  let releasedCount = 0, keptCount = 0;
  for (const [bookingNumber, entry] of Object.entries(roster)) {
    if (entry.status === 'in_custody' && !seenBookingNumbers.has(bookingNumber)) {
      if (listedPeople.has(entry.detailId) && failedPeople.has(entry.detailId)) {
        console.log(`  KEPT (detail page failed): ${entry.name} (${bookingNumber})`);
        keptCount++;
        continue;
      }
      console.log(`  RELEASED: ${entry.name} (${bookingNumber})`);
      releasedCount++;
      entry.status = 'released';
      entry.releasedAt = now;
      entry.releaseSource = 'detected';
      const logEntry = log.find(e => e.idnum === bookingNumber);
      if (logEntry) {
        logEntry.status = 'released';
        logEntry.releasedAt = now;
        logEntry.releaseSource = 'detected';
      }
    }
  }

  labelReleaseSources(roster, log);

  writeJSON(ROSTER_FILE, roster);
  writeJSON(LOG_FILE, log);

  const inCustody = Object.values(roster).filter(e => e.status === 'in_custody').length;
  writeJSON(STATUS_FILE, { inCustody, lastUpdated: now });

  console.log(`[${nowPST()}] Done. ${newBookings} new, ${releasedCount} released, ${dispositionUpdates} disposition update(s), ${fetchErrors} fetch error(s), ${keptCount} kept because their page failed. ${inCustody} in custody.`);
}

run().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
