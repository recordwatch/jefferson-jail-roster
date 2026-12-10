// End-to-end tests: run the real scrape.js against saved pages (FIXTURE_DIR)
// in a throwaway DATA_DIR, so they never touch ./data or the county's server.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ── Page builders (same markup shape as the live pages, made-up people) ──────

const LIST_HEAD   = ['Name', 'Subject Number', 'Scheduled Release Date', 'Gender'];
const CHARGE_HEAD = ['Number', 'Charge Description', 'Offense Date', 'Docket Number', 'Disposition', 'Disposition Date', 'Arresting Agency', 'Bond'];
const BOND_HEAD   = ['Bond Number', 'Bond Type', 'Bond Amount'];
const COURT_HEAD  = ['Charges', 'Court'];
const thead = hs => `<thead><tr>${hs.map(h => `<th>${h}</th>`).join('')}</tr></thead>`;

// person n: detail id -n, booking 2026-0000(n), one charge with one $5,000 bond.
const person = (n, booking = `2026-${String(n).padStart(8, '0')}`) => ({ id: `-${400000 + n}`, name: `LAST${n}, FIRST`, subject: `S${n}`, booking });
const many = (n, from = 1) => Array.from({ length: n }, (_, i) => person(from + i));

function listPage(people, head = LIST_HEAD) {
  const rows = people.map(p => `<tr><td class="Name"><a href="/NewWorld.InmateInquiry/Jefferson/Inmate/Detail/${p.id}">${p.name}</a></td>
    <td class="SubjectNumber">${p.subject}</td><td class="ScheduledReleaseDate"></td><td class="Gender">M</td></tr>`).join('');
  return `<html><body><div class="Results"><table>${thead(head)}<tbody>${rows}</tbody></table></div></body></html>`;
}

function detailPage(p, { chargeHead = CHARGE_HEAD } = {}) {
  return `<html><body>
  <div id="DemographicInformation"><ul class="FieldList">
    <li class="Name"><span>${p.name}</span></li><li class="SubjectNumber"><span>${p.subject}</span></li>
    <li class="Age"><span>40</span></li><li class="Gender"><span>M</span></li></ul></div>
  <div id="BookingHistory"><div class="Booking"><h3>Booking <span>${p.booking}</span></h3>
    <div class="BookingData"><ul class="FieldList"><li class="BookingDate"><span>12/01/2026 9:10 PM</span></li>
      <li class="HousingFacility"><span>JCJ</span></li><li class="BookingOrigin"><span>JCSO</span></li></ul></div>
    <div class="BookingBonds"><table>${thead(BOND_HEAD)}<tbody><tr><td>B1</td><td>CASH</td><td>$5,000.00</td></tr></tbody></table></div>
    <div class="BookingCharges"><table>${thead(chargeHead)}<tbody><tr><td>1</td><td>THEFT 3</td><td>12/01/2026</td><td>26-1</td><td></td><td></td><td>JCSO</td><td>B1</td></tr></tbody></table></div>
    <div class="BookingCourtInfo"><table>${thead(COURT_HEAD)}<tbody><tr><td>No data</td></tr></tbody></table></div>
  </div></div></body></html>`;
}

// ── Harness ──────────────────────────────────────────────────────────────────

let dir;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jefferson-test-')); });

// failPages: ids whose detail page is missing (= failed fetch).
// detailOpts: { id: options for detailPage }.
// freshStart: set ALLOW_FRESH_START. Defaults to on only while the test has no
// data yet, so each test's first run builds its data like a real first run.
function run(people, { failPages = [], detailOpts = {}, listHead, freshStart } = {}) {
  if (freshStart === undefined) freshStart = !fs.existsSync(path.join(dir, 'data', 'change_log.json'));
  const fx = path.join(dir, 'fx');
  fs.rmSync(fx, { recursive: true, force: true });
  fs.mkdirSync(fx, { recursive: true });
  fs.writeFileSync(path.join(fx, 'list-1.html'), listPage(people, listHead));
  for (const p of people) {
    if (!failPages.includes(p.id)) fs.writeFileSync(path.join(fx, `detail-${p.id}.html`), detailPage(p, detailOpts[p.id]));
  }
  return new Promise(resolve => {
    execFile(process.execPath, [path.join(ROOT, 'scrape.js')], {
      env: { ...process.env, TZ: 'America/Los_Angeles', DATA_DIR: path.join(dir, 'data'), FIXTURE_DIR: fx, ALLOW_FRESH_START: freshStart ? '1' : '' },
    }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, out: stdout + stderr }));
  });
}
const read = f => JSON.parse(fs.readFileSync(path.join(dir, 'data', f), 'utf8'));
const raw = f => fs.readFileSync(path.join(dir, 'data', f), 'utf8');
const logOf = b => read('change_log.json').filter(e => e.idnum === b);
const status = b => read('roster.json')[b]?.status;

// ── Empty / failed pages ─────────────────────────────────────────────────────

test('empty list: run fails and nothing is written', async () => {
  assert.equal((await run(many(3))).code, 0);
  const before = [raw('change_log.json'), raw('roster.json')];
  const r = await run([]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /Got 0 rows/);
  assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
});

test("one person's detail page fails: kept in custody, not released; others unaffected", async () => {
  const [a, b, c] = many(3);
  assert.equal((await run([a, b, c])).code, 0);
  const r = await run([a, b, c], { failPages: [b.id] });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /KEPT \(detail page failed\): LAST2, FIRST/);
  assert.equal(status(b.booking), 'in_custody');
  assert.equal(logOf(b.booking)[0].releasedAt, null);
  assert.equal(read('roster.json')[b.booking].charges[0].bail, '$5,000.00', 'old charge data kept');
  // Page back next run: still one record, still in custody, no reversal.
  assert.equal((await run([a, b, c])).code, 0);
  assert.equal(logOf(b.booking).length, 1);
  assert.equal(logOf(b.booking)[0].releaseReversals, undefined);
});

test('every detail page fails: run fails and nothing is written', async () => {
  const people = many(4);
  assert.equal((await run(people)).code, 0);
  const before = [raw('change_log.json'), raw('roster.json')];
  const r = await run(people, { failPages: people.map(p => p.id) });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /All 4 detail pages failed/);
  assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
});

// ── Releases ─────────────────────────────────────────────────────────────────

test('person gone from the list: released, labeled detected in both files', async () => {
  const [a, b] = many(2);
  await run([a, b]);
  assert.equal((await run([a])).code, 0);
  assert.equal(status(b.booking), 'released');
  assert.equal(read('roster.json')[b.booking].releaseSource, 'detected');
  assert.equal(logOf(b.booking)[0].releaseSource, 'detected');
  assert.match(logOf(b.booking)[0].releasedAt, /^\d{2}\/\d{2}\/\d{4}, \d{2}:\d{2}:\d{2}$/);
  assert.equal(read('roster.json')[a.booking].releaseSource, null, 'still in custody: no label');
});

test('person still listed with a new booking: old booking released, new one in custody', async () => {
  const a = person(1);
  await run([a, person(2)]);
  const rebooked = { ...a, booking: '2026-00000999' };
  assert.equal((await run([rebooked, person(2)])).code, 0);
  assert.equal(status(a.booking), 'released');
  assert.equal(status(rebooked.booking), 'in_custody');
});

test('small jail, real big drop: 8 of 21 leave in one run and are released (no percentage check)', async () => {
  const people = many(21);
  await run(people);
  const r = await run(people.slice(8));
  assert.equal(r.code, 0, r.out);
  assert.equal(read('change_log.json').filter(e => e.status === 'released').length, 8);
});

// ── Reappearance ─────────────────────────────────────────────────────────────

test('released booking listed again: back in custody, the undone release is kept', async () => {
  const [a, b] = many(2);
  await run([a, b]);
  await run([a]);
  const releasedAt = logOf(b.booking)[0].releasedAt;
  const r = await run([a, b]);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /REAPPEARED: LAST2, FIRST/);
  for (const e of [read('roster.json')[b.booking], logOf(b.booking)[0]]) {
    assert.equal(e.status, 'in_custody');
    assert.equal(e.releasedAt, null);
    assert.equal(e.releaseSource, null);
    assert.equal(e.releaseReversals.length, 1);
    assert.equal(e.releaseReversals[0].releasedAt, releasedAt);
    assert.equal(e.releaseReversals[0].releaseSource, 'detected');
  }
  assert.equal(logOf(b.booking).length, 1, 'no duplicate record');
  // Released and back again: the history grows, and survives ordinary runs.
  await run([a]);
  await run([a, b]);
  await run([a, b]);
  assert.equal(read('roster.json')[b.booking].releaseReversals.length, 2);
  assert.equal(logOf(b.booking)[0].releaseReversals.length, 2);
});

// ── Data files ───────────────────────────────────────────────────────────────

test('corrupt change_log.json or roster.json: run fails and the file is left as it was', async () => {
  for (const file of ['change_log.json', 'roster.json']) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jefferson-test-'));
    assert.equal((await run(many(2))).code, 0);
    fs.writeFileSync(path.join(dir, 'data', file), '{"truncated": ');
    const r = await run(many(2));
    assert.equal(r.code, 1, `${file}: ${r.out}`);
    assert.match(r.out, new RegExp(`Could not parse ${file.replace('.', '\\.')}`));
    assert.equal(raw(file), '{"truncated": ');
  }
});

test('no data files yet: a first run with ALLOW_FRESH_START starts fresh', async () => {
  const r = await run(many(3), { freshStart: true });
  assert.equal(r.code, 0, r.out);
  assert.equal(read('change_log.json').length, 3);
});

test('no data files and no ALLOW_FRESH_START: run fails and nothing is written', async () => {
  const r = await run(many(3), { freshStart: false });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /roster\.json is missing/);
  assert.equal(fs.existsSync(path.join(dir, 'data', 'change_log.json')), false);
});

test('one data file lost later: run fails and the other file is left as it was', async () => {
  for (const file of ['change_log.json', 'roster.json']) {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jefferson-test-'));
    assert.equal((await run(many(2))).code, 0);
    const other = file === 'roster.json' ? 'change_log.json' : 'roster.json';
    const before = raw(other);
    fs.rmSync(path.join(dir, 'data', file));
    const r = await run(many(3), { freshStart: false });
    assert.equal(r.code, 1, `${file}: ${r.out}`);
    assert.match(r.out, new RegExp(`${file.replace('.', '\\.')} is missing`));
    assert.equal(raw(other), before);
    assert.equal(fs.existsSync(path.join(dir, 'data', file)), false);
  }
});

test('corrupt file is still refused even with ALLOW_FRESH_START', async () => {
  assert.equal((await run(many(2))).code, 0);
  fs.writeFileSync(path.join(dir, 'data', 'change_log.json'), '{"truncated": ');
  const r = await run(many(2), { freshStart: true });
  assert.equal(r.code, 1, r.out);
  assert.equal(raw('change_log.json'), '{"truncated": ');
});

// ── Column headers ───────────────────────────────────────────────────────────

test('list headers changed: run fails and nothing is written', async () => {
  const people = many(3);
  await run(people);
  const before = [raw('change_log.json'), raw('roster.json')];
  for (const listHead of [['Subject Number', 'Name', 'Scheduled Release Date', 'Gender'], [...LIST_HEAD, 'Age']]) {
    const r = await run(people, { listHead });
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /Roster list headers changed/);
    assert.deepEqual([raw('change_log.json'), raw('roster.json')], before);
  }
});

test("one person's charge table gains a column: that page counts as failed, booking and bail kept", async () => {
  const [a, b] = many(2);
  await run([a, b]);
  const chargeHead = [...CHARGE_HEAD.slice(0, 7), 'Court', 'Bond'];
  const r = await run([a, b], { detailOpts: { [b.id]: { chargeHead } } });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Booking 2026-00000002 charges headers changed/);
  assert.equal(status(b.booking), 'in_custody');
  assert.equal(read('roster.json')[b.booking].charges[0].bail, '$5,000.00');
});

test('headers with different spacing or case still pass', async () => {
  const r = await run(many(2), { listHead: ['  name ', 'SUBJECT   NUMBER', 'Scheduled\n Release Date', 'gender'] });
  assert.equal(r.code, 0, r.out);
});

test('bail comes from the Bond column (8th) matched to the bond table', async () => {
  await run([person(1)]);
  const c = read('roster.json')[person(1).booking].charges[0];
  assert.equal(c.bail, '$5,000.00');
  assert.equal(c.bondType, 'CASH');
  assert.equal(c.arrestAgency, 'JCSO');
});

// ── Labels on old data ───────────────────────────────────────────────────────

test('old releases without a label get detected; existing labels and blank times left alone', async () => {
  const a = person(1);
  await run([a]);
  const roster = read('roster.json'); const log = read('change_log.json');
  const add = (id, extra) => { const e = { idnum: id, bookingNumber: id, detailId: `-9${id}`, name: id, status: 'released', firstSeen: '11/01/2026, 08:00:00', charges: [], ...extra }; roster[id] = { ...e }; log.push({ ...e }); };
  add('OLD1', { releasedAt: '11/05/2026, 06:10:20' });
  add('OLD2', { releasedAt: '11/06/2026, 07:00:00', releaseSource: 'county' });
  add('OLD3', { releasedAt: '' });
  fs.writeFileSync(path.join(dir, 'data', 'roster.json'), JSON.stringify(roster));
  fs.writeFileSync(path.join(dir, 'data', 'change_log.json'), JSON.stringify(log));
  assert.equal((await run([a])).code, 0);
  assert.equal(read('roster.json').OLD1.releaseSource, 'detected');
  assert.equal(logOf('OLD1')[0].releaseSource, 'detected');
  assert.equal(read('roster.json').OLD2.releaseSource, 'county', 'existing label kept');
  assert.equal(read('roster.json').OLD3.releaseSource, undefined, 'blank release time left unlabeled');
});
