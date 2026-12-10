// End-to-end runs of the real scrape.js against built pages in a throwaway
// DATA_DIR: the strict data-file read, the 0-row exit, the drop guard and
// detail-page failures.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

// The list page: one row per person, in the county's markup.
function listPage(ns) {
  const rows = ns.map(n => `<tr><td class="Name"><a href="/NewWorld.InmateInquiry/Jefferson/Inmate/Detail/-${n}">PERSON, NUMBER${n}</a></td><td class="SubjectNumber">S${n}</td><td class="ScheduledReleaseDate"></td><td class="Gender">M</td></tr>`);
  return `<html><body><div class="Results"><table><tbody>${rows.join('\n')}</tbody></table></div></body></html>`;
}
// A detail page with one booking per entry in `bookings`.
function detailPage(n, bookings = [`B${n}`]) {
  const b = bookings.map(bn => `<div class="Booking"><h3>Booking <span>${bn}</span></h3>
<div class="BookingData"><ul class="FieldList"><li class="BookingDate"><span>12/01/2026 10:00 AM</span></li><li class="HousingFacility"><span>JCJ</span></li></ul></div>
<div class="BookingBonds"><table><tbody><tr><td>1</td><td>CASH</td><td>$500.00</td></tr></tbody></table></div>
<div class="BookingCharges"><table><tbody><tr><td>1</td><td>THEFT 3</td><td>12/01/2026</td><td>C${n}</td><td></td><td></td><td>JCSO</td><td>1</td></tr></tbody></table></div></div>`).join('\n');
  return `<html><body><div id="DemographicInformation"><ul class="FieldList"><li class="Name"><span>PERSON, NUMBER${n}</span></li><li class="SubjectNumber"><span>S${n}</span></li></ul></div><div id="BookingHistory">${b}</div></body></html>`;
}

function newDir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'jeff-guard-')); }

// One scrape.js run. `listed` people are on the list; each gets a detail page
// unless named in `noDetail` (missing file = a timeout) or overridden in
// `details` (n -> html).
function run(dir, listed, { env = {}, noDetail = [], details = {}, list } = {}) {
  const det = path.join(dir, 'detail');
  fs.rmSync(det, { recursive: true, force: true });
  fs.mkdirSync(det, { recursive: true });
  for (const n of listed) {
    if (noDetail.includes(n)) continue;
    fs.writeFileSync(path.join(det, `detail_-${n}.html`), details[n] ?? detailPage(n));
  }
  fs.writeFileSync(path.join(dir, 'list.html'), list ?? listPage(listed));
  const r = spawnSync('node', ['scrape.js'], {
    cwd: ROOT, encoding: 'utf8',
    env: { ...process.env, DATA_DIR: path.join(dir, 'data'), LIST_HTML_FILE: path.join(dir, 'list.html'), DETAIL_DIR: det, ...env },
  });
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'data', f), 'utf8')); } catch { return null; } };
  const roster = read('roster.json') || {};
  return {
    code: r.status, out: `${r.stdout}${r.stderr}`,
    rows: (read('change_log.json') || []).length,
    released: Object.values(roster).filter(e => e.status === 'released').length,
    inCustody: Object.values(roster).filter(e => e.status === 'in_custody').length,
    roster,
  };
}
function seeded(n) {
  const dir = newDir();
  const s = run(dir, range(1, n), { env: { ALLOW_FRESH_START: '1' } });
  assert.equal(s.code, 0, s.out);
  return dir;
}

test('first run with ALLOW_FRESH_START builds the data; without it, stops', () => {
  const r = run(newDir(), range(1, 5), { env: { ALLOW_FRESH_START: '1' } });
  assert.equal(r.code, 0, r.out);
  assert.equal(r.inCustody, 5);
  const dir = newDir();
  const stop = run(dir, range(1, 5));
  assert.equal(stop.code, 1);
  assert.match(stop.out, /roster\.json is missing/);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'change_log.json')), false);
});

test('corrupt or empty data file -> stops and leaves it as it was', () => {
  const dir = seeded(5);
  const f = path.join(dir, 'data', 'change_log.json');
  fs.writeFileSync(f, '[{"idnum": "B1", trunc');
  for (const env of [{}, { ALLOW_FRESH_START: '1' }]) {
    const r = run(dir, range(1, 5), { env });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /change_log\.json can't be read/);
    assert.equal(fs.readFileSync(f, 'utf8'), '[{"idnum": "B1", trunc');
  }
  fs.writeFileSync(path.join(dir, 'data', 'roster.json'), '');
  assert.match(run(dir, range(1, 5)).out, /roster\.json can't be read/);
});

test('0 rows or a maintenance page -> exit 1, nothing released', () => {
  for (const list of [listPage([]), '<html><body>Site maintenance</body></html>']) {
    const dir = seeded(8);
    const r = run(dir, [], { list });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Got 0 rows/);
    assert.equal(r.inCustody, 8);
  }
});

test('one detail page times out -> that person stays in custody', () => {
  const dir = seeded(10);
  const r = run(dir, range(1, 10), { noDetail: [3] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Detail fetch failed for PERSON, NUMBER3/);
  assert.equal(r.released, 0);
  assert.equal(r.roster.B3.status, 'in_custody');
  // Next run with the page back: still one record, still in custody.
  const next = run(dir, range(1, 10));
  assert.equal(next.code, 0, next.out);
  assert.equal(next.rows, 10);
  assert.equal(next.roster.B3.status, 'in_custody');
});

test('detail page with no bookings (error page) -> person kept in custody', () => {
  const dir = seeded(10);
  const r = run(dir, range(1, 10), { details: { 4: '<html><body>Server Error</body></html>' } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /lists no bookings; keeping what we have/);
  assert.equal(r.released, 0);
});

test('every detail page fails -> exit 1, nothing released', () => {
  const dir = seeded(6);
  const r = run(dir, range(1, 6), { noDetail: range(1, 6) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /All 6 detail fetches failed/);
  assert.equal(r.inCustody, 6);
});

test('a real release still works: person off the list is released', () => {
  const dir = seeded(10);
  const r = run(dir, range(2, 10));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.released, 1);
  assert.equal(r.roster.B1.status, 'released');
});

test('8 of 19 leave (worst real run) -> goes through', () => {
  const r = run(seeded(19), range(9, 19));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.released, 8);
});

test('10 of 20 leave -> goes through; 11 of 20 -> stops, nothing released', () => {
  const ok = run(seeded(20), range(11, 20));
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.released, 10);
  const stop = run(seeded(20), range(12, 20));
  assert.equal(stop.code, 1, stop.out);
  assert.match(stop.out, /11 of the 20 in custody last run are missing/);
  assert.equal(stop.inCustody, 20);
});

test('small roster: 10 of 14 leave goes through (not more than 10 people)', () => {
  const r = run(seeded(14), range(11, 14));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.released, 10);
});

test('15 of 20 missing -> stops; allow_large_drop -> goes through', () => {
  const dir = seeded(20);
  const stop = run(dir, range(16, 20));
  assert.equal(stop.code, 1);
  const ok = run(dir, range(16, 20), { env: { ALLOW_LARGE_DROP: '1' } });
  assert.equal(ok.code, 0, ok.out);
  assert.equal(ok.released, 15);
  assert.match(ok.out, /ALLOW_LARGE_DROP: accepting 15 of 20 missing/);
});

test('15 missing hidden by 15 junk new rows (head count flat) -> stops', () => {
  const r = run(seeded(20), [...range(16, 20), ...range(501, 515)]);
  assert.equal(r.code, 1, r.out);
  assert.equal(r.rows, 20);
});

test('a listed person with two bookings, one dropped from the detail page -> only that booking released', () => {
  const dir = seeded(5);
  const two = run(dir, range(1, 5), { details: { 2: detailPage(2, ['B2', 'B2b']) } });
  assert.equal(two.code, 0, two.out);
  assert.equal(two.inCustody, 6);
  const r = run(dir, range(1, 5));
  assert.equal(r.code, 0, r.out);
  assert.equal(r.roster.B2b.status, 'released');
  assert.equal(r.roster.B2.status, 'in_custody');
});
