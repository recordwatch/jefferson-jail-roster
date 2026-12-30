# Jefferson Jail Roster — Project Context

## Standing rules (every session, before any work)
1. Always paste the full, real diff (`git diff` output). Never a summary.
2. Never commit until the user replies "commit", with one exception (added 2026-12-30 by the user): look and feel / theme changes to just the page, with no data change. For those, commit and push on your own, paste the full diff and a brief summary in the reply, and open a draft PR. Anything that touches data, scrapers, parsers or stored files still waits for "commit".
3. Every release here is `releaseSource: 'detected'` (our scrape time): the
   site publishes no release time. Never label one `county` unless the site
   starts publishing a release time that actually parses.
4. Test edge cases and list the actual cases run: blank, unparseable, small
   populations (this jail is ~20 people; a real Monday drops ~40%),
   reappearance (a released booking listed again), empty or error pages.
5. Flag anything uncertain and ask, instead of deciding silently.
6. `git pull` before auditing, so the checkout matches deployed `main`.
7. After pushing a data backfill, wait for the next scrape run and confirm
   the backfilled counts survived before calling it done.

## Pending verification
Built and merged but not yet seen in production. Remove an item once it's
confirmed, noting the date and evidence.
1. **Failed-page hold** (added 2026-12-10): the first `KEPT (detail page
   failed)` line in a run log. Check that booking stayed in custody and wasn't
   duplicated, and that it was released only once the person left the list.
2. **Reappearance** (added 2026-12-10): the first `REAPPEARED` line. Check the
   booking keeps its earlier release in `releaseReversals` and has one record.

**Verified:**
- 2026-12-24: cron-job.org trigger. The first runs it started (12:27, 12:57
  and 13:27 UTC) were all `workflow_dispatch` and green, 30 minutes apart.
- 2026-12-10: Release labels. Run 48649106968 (21:14 UTC, the first after
  the missing-file check merged) left 167 releases, all `detected`, in both
  files. On 2026-12-21 main had 185 releases in both files, all `detected`,
  and no in-custody record with a label.

## Audit status
Audited 2026-12-10 (source map, guards, data quality). The live list (13) and
all 13 detail pages matched the parser column for column; stored data had 180
records, 0 duplicate booking numbers, 0 unparseable times, 0 releases before
booking, 0 releases that flipped back. Fixed the same day: failed detail page
no longer releases the person, empty list fails, all-pages-failed fails,
corrupt files stop the run, header checks, reappearance history,
`releaseSource` labels, tests. Scheduling fixed 2026-12-24: GitHub's
`schedule:` had run it only hours apart (measured 2026-12-21 over the last 26
runs: median gap about 5.4 hours, longest about 18 hours). cron-job.org job
`jefferson` (9151844) now starts it every 30 minutes; its first run (12:27 UTC
2026-12-24) got 204 and committed data. The `schedule:` trigger is removed.

## What it is
A public jail roster monitor for Jefferson County, WA (Port Townsend). Polls the county's Tyler Technologies "NewWorld.InmateInquiry" system every 30 minutes (started by cron-job.org), tracks bookings and per-charge disposition for everyone currently in custody.

## URLs
- **Live site:** https://jefferson.wajaildata.org (custom domain added 2026-11-28; the old github.io URL redirects here)
- **GitHub repo:** https://github.com/recordwatch/jefferson-jail-roster
- **Source data:** https://gisweb.jeffcowa.us/NewWorld.InmateInquiry/Jefferson (embedded via iframe on https://www.co.jefferson.wa.us/174/Jail-Inmate-Search)

## Architecture
- **Scraper:** `scrape.js` — standalone Node.js script, run by GitHub Actions. **cron-job.org** starts it through `workflow_dispatch` every 30 min (:27 and :57 Pacific); there is no GitHub `schedule` (removed 2026-12, when GitHub's cron ran only every 5-18 hours)
- **Frontend:** React + Vite, served as static files on GitHub Pages (`gh-pages` branch)
- **Data storage:** JSON files committed to git in `data/` — no server, no database
- **Hosting cost:** $0

## Scheduling
- The only trigger is an external **cron-job.org** job, `jefferson` (9151844,
  added 2026-12-24), that POSTs every 30 minutes (:27 and :57 Pacific) to
  `https://api.github.com/repos/recordwatch/jefferson-jail-roster/actions/workflows/scrape.yml/dispatches`
  with body `{"ref":"main"}`. GitHub's own `schedule:` was removed (user's
  choice, 2026-12-24, same as Thurston and Kitsap): on its own it ran hours
  apart (see Audit status).
- Each cron-job.org job has its own fine-grained GitHub token (Actions:
  read & write); it is not one shared token (corrected 2026-12-27). There is
  no Jefferson-named token in GitHub's list on 2026-12-27, so this repo's is
  probably **"all repos - token"**, which **expires Aug 20, 2027** (a guess;
  confirm from a run). To see which token a job sends, open its latest attempt's DETAILS in
  cron-job.org: GitHub's reply header `github-authentication-token-expiration`
  is that token's expiry date. After it expires, with no `schedule:` left, runs stop entirely, with no red run
  to warn you (the 24-hour alert needs a run to fire). cron-job.org's own
  failure email is the only signal. Renaming the workflow file breaks the URL.

## Key technical notes — same vendor as Clallam, but configured very differently
This is the *same* Tyler Technologies NewWorld.InmateInquiry system as [[clallam-jail-monitor]] (`../clallam-jail-monitor`), and shares its core quirk (a non-empty query string like `?SubjectNumber=` is required to get the full result set — a bare request returns a reduced/cached-looking view). But the two counties configured the deployment very differently, so **don't assume Clallam's scraper logic transfers** — it doesn't, in several load-bearing ways:

- **No historical/released-person view at all.** Confirmed empirically: `BookingFromDate=1/1/2000` returns the same result count as no filter, `BookingToDate` set to any past date returns 0 rows, and `InCustody=True` returns identical results to the unfiltered query. The default list *is* the current-custody list — there's no rolling few-month window like Clallam.
- **No `Release Date` field exists anywhere** — not blank, not present. Clallam's booking `FieldList` always includes a `<li class="ReleaseDate">` (empty span if not released); Jefferson's `<li>` for that field doesn't exist in the DOM at all. Confirmed by grepping multiple detail pages for `class="ReleaseDate"` and finding zero matches.
- **Consequently, release detection here is diff-based, not field-based**: a booking is marked released when it disappears from the current list on a subsequent run, same approach as Whatcom/Grays Harbor. `releasedAt` is therefore a scrape-time approximation (up to ~30 min of lag), not the real release timestamp. `bookingDate` is still the source's real value, so stay-length math (`bookingDate` → `releasedAt`) is still meaningfully more accurate than using `firstSeen`, just not as precise as Clallam's fully-real timestamps.
- **List page has fewer columns**: Name, Subject Number, Scheduled Release Date, Gender only — no In-Custody flag, Multiple-Bookings flag, or Housing Facility column. (Housing Facility is still available on the *detail* page per booking, just not summarized in the list.)
- **Detail page's charge table has one fewer column**: no Attempt/Commit. 8 columns (`SeqNumber, ChargeDescription, OffenseDate, DocketNumber, Disposition, DispositionDate, ArrestingAgencies, ChargeBond`) vs. Clallam's 9 — so the bond reference sits at index 7, not 8. Get this wrong and bail amounts silently come out `null` for everyone.
- **No incremental-fetch optimization, unlike Clallam.** Clallam's politeness logic (skip re-fetching resolved subjects) exists because that county tracks ~360+ subjects across months of history. Jefferson's whole roster is ~17-30 people, all of whom are current and therefore all worth re-checking every run anyway (to catch disposition updates while someone's still in custody) — so `scrape.js` just fetches every currently-listed subject's detail page every run. Simpler code, and at this scale there's no politeness cost to justify the complexity.
- **Pagination doesn't rely on the "Showing X of Y" text** — Jefferson's small result sets don't render that element at all (Clallam always does). Instead `fetchRosterList()` just keeps paging until a page returns fewer than 100 rows.

## Safety guards (added 2026-12-10, audit)
- **Releases need positive evidence.** A booking is released only when the person (`detailId`) is gone from the list, or their detail page loaded and no longer shows that booking (a rebooking). If their detail page failed this run, the booking is kept as it was (`KEPT (detail page failed)` in the log). Before this, one timed-out page released that person, and the next run silently undid it.
- **No percentage check, on purpose.** Real Monday releases after weekend bookings reach ~40% of this ~20-person jail (8 of 21 on 2026-10-19, 7 of 20 on 11-23, 8 of 19 on 11-30), so a "10% missing" rule would trip on normal days. The ways a run can go wrong are handled directly instead:
  - an empty list fails the run, with nothing written (it used to exit 0, so a layout change would have stayed green);
  - if every detail page fails, the run fails, with nothing written;
  - a data file that won't parse stops the run instead of being read as empty and overwritten.
  - a missing data file stops the run too, unless `ALLOW_FRESH_START=1` (workflow input `allow_fresh_start`, for a first run or a deliberate rebuild only). Before this a lost `roster.json` or `change_log.json` silently started from empty.
- **Header checks.** `LIST_HEADERS`, `CHARGE_HEADERS`, `BOND_HEADERS`, `COURT_HEADERS` in `scrapers/jefferson.js` (spacing and case ignored). A changed list header stops the run. A changed table on one detail page makes that page count as failed, so the booking keeps its old data.
- **Reappearance.** A released booking listed again goes back to `in_custody`, and the undone release is kept in `releaseReversals` (`{ releasedAt, releaseSource, reversedAt }`, oldest first), logged as `REAPPEARED`.
- **`releaseSource`** is `detected` on every release (older ones are labeled on the next run; only fills a missing label).
- **Courts:** the county's court table says "No data" on every page (0 of 325 charges ever had one). Not a parser bug.
- **Tests:** `npm test` (`test/jefferson.test.js`, 14 cases) runs `scrape.js` against saved pages in a temp folder via `DATA_DIR` and `FIXTURE_DIR` (test-only; the workflow never sets them). 9 of the 14 fail on the pre-audit code; the other 5 check behavior that was already right.

## Key files
- `scrape.js` — main scraper: full-refresh-every-run over the current list, diff-based release detection, writes all `data/*.json`
- `scrapers/jefferson.js` — list-page pagination + per-subject detail parsing, adapted for the missing columns/fields described above
- `utils.js` — `nowPST()` + `sleep()` helpers (shared shape with Clallam)
- `data/roster.json` — current state, keyed by **bookingNumber**
- `data/change_log.json` — full history of all bookings this monitor has observed, newest first
- `data/status.json` — `{inCustody, lastUpdated}`
- `.github/workflows/scrape.yml` — GitHub Actions workflow (scrape + build + deploy), unchanged from Clallam's
- `frontend/` — copied nearly verbatim from `clallam-jail-monitor/frontend`: `App.jsx`, `BookingCard.jsx`, `HistoryLog.jsx`, `StatBar.jsx`, `HBarList.jsx`, `StatsPage.jsx`, `statsUtils.js` are all **unmodified** — the data shape is a strict subset of Clallam's (missing fields like `attemptCommit`/`court` just render as absent, since the JSX already guards on truthiness), so no changes were needed. Only `Header.jsx`, `index.css` (recolored), `favicon.svg`, and `index.html`/`package.json` (naming) were changed.

## Data format
Same shape as `clallam-jail-monitor`'s `roster.json`/`change_log.json` entries, with these fields always `null`/absent since the source doesn't provide them: real `releasedAt` (scrape-time instead), `scheduledReleaseDate` per detail booking is present but list-level `inCustody`/`multipleBookings`/`housingFacility` summary columns aren't. Each charge omits `attemptCommit`.

## Color scheme
- Gray look since 2026-12-30, shared with wajaildata.org: palette in `frontend/src/theme.css` (from `mason-jail-roster` `GRAY_COLORS`), Barlow Condensed headings, Lato body, Cardo italic names in a lighter card, charcoal top bar, double line kept under the header
- Light only: dark mode and its toggle were removed (user's call); page is cream `#F2EFE6`, name cards `#FBF9F4`
- Red, yellow and green are only for data, never decoration; no blue

## Related projects
- **Clallam Jail Roster** — `../clallam-jail-monitor` (same vendor, richer data — read its CLAUDE.md first if touching this scraper)
- **Whatcom Jail Roster** — `../whatcom-jail-monitor`
- **Grays Harbor Jail Roster** — `../grays-harbor-jail-monitor`
- **Mason County Jail Roster** — `../mason-jail-roster` (also serves the wajaildata.org hub page)
- **Washington Jail Data hub** — https://wajaildata.org — links to this site from `mason-jail-roster/hub-map.js`

## Setup steps
All done. The site is live at jefferson.wajaildata.org, and the wajaildata.org
hub links to it from `mason-jail-roster/hub-map.js` (the hub no longer uses a
`.nav-section` in `server.js`).
