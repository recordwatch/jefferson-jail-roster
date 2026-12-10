import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { dirname } from 'path';
import { fetchRosterList, fetchInmateDetail } from './scrapers/jefferson.js';
import { nowPST, sleep } from './utils.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
// DATA_DIR lets the tests run the real scraper against a throwaway folder.
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const ROSTER_FILE = path.join(DATA_DIR, 'roster.json'); // bookingNumber -> entry
const LOG_FILE    = path.join(DATA_DIR, 'change_log.json');
const STATUS_FILE = path.join(DATA_DIR, 'status.json');

const REQUEST_GAP_MS = 150;

// More than this share AND this many of last run's in-custody bookings
// belonging to people no longer on the list means the list is probably broken
// or partial, not a mass release. Loose on purpose: the jail holds about 20
// people and runs are hours apart, so real swings are big. Backtest of 231
// runs (2026-09..12-09): at most 8 of 19 (42%) left between two runs.
const MAX_DROP_RATIO = 0.5;
const MAX_DROP_PEOPLE = 10;

// Strict read. A missing file stops the run unless ALLOW_FRESH_START=1 (the
// very first run, or a deliberate rebuild); a file that doesn't parse always
// stops it. Before 2026-12-10 either case silently started from empty, so a
// corrupt change_log.json wiped the whole history and the run exited 0.
function readJSON(file, fallback) {
  if (!fs.existsSync(file)) {
    if (process.env.ALLOW_FRESH_START === '1') return fallback;
    console.error(`${path.basename(file)} is missing. Refusing to start from empty; set ALLOW_FRESH_START=1 for a first run.`);
    process.exit(1);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf-8'));
  } catch (err) {
    console.error(`${path.basename(file)} can't be read (${err.message}). Refusing to overwrite it.`);
    process.exit(1);
  }
}

function writeJSON(file, data) {
  fs.writeFileSync(file, JSON.stringify(data));
}

function buildEntry(detail, booking, row, prevFirstSeen, now) {
  return {
    idnum: booking.bookingNumber,
    bookingNumber: booking.bookingNumber,
    detailId: row.detailId,
    subjectNumber: detail.subjectNumber,
    name: detail.name,
    age: detail.age,
    gender: detail.gender,
    status: 'in_custody',
    firstSeen: prevFirstSeen || now,
    bookingDate: booking.bookingDate,
    releasedAt: null,
    scheduledReleaseDate: booking.scheduledReleaseDate || null,
    housingFacility: booking.housingFacility || null,
    bookingAgency: booking.bookingOrigin || null,
    totalBondAmount: booking.totalBondAmount || null,
    totalBailAmount: booking.totalBailAmount || null,
    bonds: booking.bonds,
    charges: booking.charges,
    hasDetail: true,
  };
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

  // Exit 1, not 0: an empty list is a failed scrape, so the health check
  // counts it and the workflow keeps the last good data.
  if (rows.length === 0) {
    console.error('Got 0 rows — skipping to avoid wiping data.');
    process.exit(1);
  }
  console.log(`  ${rows.length} currently-booked subject(s) on the roster`);

  // A person is on the list if their detail id or subject number is.
  const listedDetailIds = new Set(rows.map(r => r.detailId));
  const listedSubjects = new Set(rows.map(r => r.subjectNumber).filter(Boolean));
  const isListed = e => listedDetailIds.has(e.detailId) || (e.subjectNumber && listedSubjects.has(e.subjectNumber));
  const wasInCustody = Object.values(roster).filter(e => e.status === 'in_custody');
  const missing = wasInCustody.filter(e => !isListed(e)).length;
  if (missing > MAX_DROP_PEOPLE && missing > wasInCustody.length * MAX_DROP_RATIO) {
    if (process.env.ALLOW_LARGE_DROP !== '1') {
      console.error(`Got ${rows.length} rows; ${missing} of the ${wasInCustody.length} in custody last run are missing — skipping to avoid false releases. If this is a real drop, run the workflow by hand with allow_large_drop.`);
      process.exit(1);
    }
    console.log(`  ALLOW_LARGE_DROP: accepting ${missing} of ${wasInCustody.length} missing (${rows.length} listed).`);
  }

  const now = nowPST();
  const seenBookingNumbers = new Set();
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
      detail = null;
      console.error(`  Detail fetch failed for ${row.name} (${row.detailId}): ${err.message}`);
    }
    // No detail (a timeout, an error page or a page with no bookings) tells
    // us nothing about this person's bookings, so keep the ones we have in
    // custody as they are. Before 2026-12-10 one timeout released them
    // falsely, and the next run quietly undid it.
    if (!detail || detail.bookings.length === 0) {
      if (detail) console.error(`  Detail page for ${row.name} (${row.detailId}) lists no bookings; keeping what we have.`);
      fetchErrors++;
      for (const e of wasInCustody) {
        if (e.detailId === row.detailId || (row.subjectNumber && e.subjectNumber === row.subjectNumber)) seenBookingNumbers.add(e.bookingNumber);
      }
      continue;
    }

    for (const booking of detail.bookings) {
      seenBookingNumbers.add(booking.bookingNumber);
      const existing = roster[booking.bookingNumber];
      const entry = buildEntry(detail, booking, row, existing?.firstSeen, now);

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

  // This site exposes no release date at all — a booking that was in
  // custody last run but isn't on today's list is the only signal we get,
  // so status/releasedAt here are scrape-time approximations, not the real
  // release timestamp (unlike Clallam, which reads it straight off the page).
  let releasedCount = 0;
  for (const [bookingNumber, entry] of Object.entries(roster)) {
    if (entry.status === 'in_custody' && !seenBookingNumbers.has(bookingNumber)) {
      console.log(`  RELEASED: ${entry.name} (${bookingNumber})`);
      releasedCount++;
      entry.status = 'released';
      entry.releasedAt = now;
      const logEntry = log.find(e => e.idnum === bookingNumber);
      if (logEntry) {
        logEntry.status = 'released';
        logEntry.releasedAt = now;
      }
    }
  }

  // Every detail failing means the site is down or changed: fail the run so
  // the health check counts it (nothing was released either way).
  if (fetchErrors === rows.length) {
    console.error(`All ${rows.length} detail fetches failed — not writing anything.`);
    process.exit(1);
  }

  writeJSON(ROSTER_FILE, roster);
  writeJSON(LOG_FILE, log);

  const inCustody = Object.values(roster).filter(e => e.status === 'in_custody').length;
  writeJSON(STATUS_FILE, { inCustody, lastUpdated: now });

  console.log(`[${nowPST()}] Done. ${newBookings} new, ${releasedCount} released, ${dispositionUpdates} disposition update(s), ${fetchErrors} fetch error(s). ${inCustody} in custody.`);
}

run().catch(err => {
  console.error('Fatal:', err);
  process.exit(1);
});
