# Parallel session handoff: claimant names

**Completed on 24 December 2026** and joined into `master` (commits `d6ff112`
and `db0769c`). Kept as a record of the brief; the boxes in section 7 were never
ticked here. The current state is in [HANDOFF.md](../HANDOFF.md).

Written 24 December 2026. For a second Claude Code session working at the same
time as the main one. Read [CLAUDE.md](../CLAUDE.md), [CONTEXT.md](../CONTEXT.md)
and [HANDOFF.md](../HANDOFF.md) first (sections 5 and 10 above all); this file
adds only what the parallel work needs.

| Session | Work | Phase |
| --- | --- | --- |
| Main | Section grid, surface management, designations, withdrawals and their draft rules; then the Explorer map | 1 |
| **This one** | **Sync that loads claimant names from the ten claim listing services** | 2, started early |

## 1. The task

Build a sync that fills `claims.claimant` and `claims.claim_holder` from the
sources `claims_nv`, `claims_az`, `claims_ca`, `claims_co`, `claims_id`,
`claims_mt`, `claims_nm`, `claims_or_wa`, `claims_ut` and `claims_wy`, and stores
the sections each claim is listed in.

Not part of it: pages, inferred owners, the company table, market
capitalization, `claims_historic`, Notices and Plans, placing claims on the map.

## 2. Keeping the two sessions apart

**Files.** Work in a separate git worktree on your own branch, never in
`D:\Projects\nvr_projectgeneration` itself: the main session has uncommitted work
there. Start from commit `3f4f9e6` or later. It has everything you need.

| Yours to create | Leave alone; the main session is changing them |
| --- | --- |
| `src/sync/claimants.js` | `src/arcgis.js`, `src/sync/steps.js`, `scripts/sync.js` |
| `test/claimants.test.js` | `src/sync/stage.js`, `grid.js`, `land-status.js`, `withdrawals.js` |
| `db/migrations/006_claimants.sql` | `db/migrations/005_land_sync.sql`, `test/app.test.js`, `test/arcgis.test.js`, `test/land.test.js` |
| | `HANDOFF.md`, `CLAUDE.md`, `package.json` |

If you need a change in a file on the right, write it in your final report
instead. Registering the sync in `steps.js` is one of those: it also changes
tests in `app.test.js`, so it is done when the branches are joined.

**Migrations.** 005 is taken and is not in your branch. Use **006**, and do not
depend on 005. Migrations are tracked by file name, so the gap is harmless.

**Database.** One PostGIS container, `nvr-db`, serves both sessions. Use your own
database inside it. The sync lock and the run records are per database, so the
two sessions cannot block each other.

    docker exec nvr-db createdb -U nvr nvr_claimants

In PowerShell, set this in every shell before running anything:

    $env:PGDATABASE = 'nvr_claimants'
    npm install
    npm run db:migrate

- Never migrate, sync into or write to the database `nvr`. Reading it is fine,
  for example to compare serial numbers with its 605,411 claims.
- Do not run `npm run db:up` or `npm run db:down` from the worktree. The
  container name is fixed but the volume is named after the folder, so `db:up`
  fails or makes a second, empty volume, and `db:down` could stop the main
  session's database. The container is already running.
- Do not run `npm start`. It begins a claims sync when one is due.
- `npm test` is safe beside the main session: it makes its own scratch databases.

## 3. What to reuse

- `src/arcgis.js`: `findLayer(serviceUrl, pattern)` and `readLayer(url, {where, fields, returnGeometry, onPage})`. Pass `returnGeometry: false`. `readLayer` checks every page against the id list, and returns `vanished` for rows it could not read.
- `src/sync/run.js`: `recordSync`, `getSetting`, `today`. Call `finish(result)` as the last step inside the data transaction.
- `src/sync/open-claims.js` is the pattern to copy: temporary table, checks, then one transaction.
- `test/open-claims.test.js` shows how to fake the ArcGIS client; `test/helpers/scratch-database.js` makes the database.

Export `syncClaimants(sourceCode)`, returning `(db, arcgis, options) => recordSync(...)`,
so each state is its own step with its own record and one failure does not stop the rest.

## 4. The data, checked 24 December 2026

Row counts equal the table in HANDOFF section 10 (1,370,319 in all). Every
service was last edited on 6 December 2026. A page of 2,000 rows without shapes
takes 1.3 to 1.8 seconds.

The formats below come from the first 2,000 rows of NV, UT, OR, ID and MT.
AZ, CA, CO, NM and WY have the same field names but their values were not
sampled: check them.

| Trap | Detail |
| --- | --- |
| Address | `claims_nv` already ends in a layer id. The other nine are service addresses; find the layer by name (`Arizona Mining Claims Listings Points`) |
| Object id | `OBJECTID` in Nevada, `OBJECTID_1` elsewhere. Use the `idField` the service reports |
| Several rows per claim | One per quarter section touched. Deduplicate on `Serial_Number` |
| **Several claimants per claim** | Co-holders are real: 174 of 965 Nevada claims in the sample, about 4% elsewhere. Keep them all; do not pick one |
| Masked | `XXXXXXXXXX` in both `Claimant` and `Customer_Id`. NV 29,085 rows, ID 10,148, MT 10,081, OR 6,172, UT 4,469. One claimant row with `is_masked = true`. The spelling is in `meta.setting` |
| Customer id | Most end in a stray `.0`. Remove it |
| Dates | Use `LocDate` (milliseconds, UTC). Sometimes empty (NV 141 rows). Reject future dates |
| Next payment | `Next_Pmt_Due_Date` is text: `9/1/2027` in Nevada, `2027-09-01` in the others |
| County | A claim can touch two; `claim_holder.county` holds one. Choose the same one every time |
| State | Do not take it from the listing. Montana's includes South Dakota, Oregon's includes Washington |
| Section | `MTRS` = `21 0260N 0480E 001` (meridian, township, range, section). `QSecID` adds the quarter: `21 0260N 0480E 001 NW` |

The section matters to the main session: 15,129 open claims have no shape in
BLM's layer and look like open ground. Store the distinct serial number, `MTRS`
and quarter for every claim, in a new table in 006 (suggested:
`claims.claim_section`). Placing them on the map is the main session's work.

## 5. Schema points to settle in 006

- `claims.claimant` has `UNIQUE (name_raw, customer_id)`, which lets duplicates in when the customer id is empty. PostgreSQL 16 supports `UNIQUE NULLS NOT DISTINCT`.
- The key of `claims.claim_holder` is `(serial_number, claimant_id, basis)`, without the source. Measure whether one serial number appears in two services. If so, one service's sync must not mark the other's holders as no longer current.

## 6. Rules the sync must keep

- **Never delete a holder.** When a claim or claimant drops out of a listing, set `is_current = false`. No service lists holders of closed claims, so this is the only record of them.
- Stop, changing nothing, when a service has more than 10% fewer rows than its last good sync (`sync_drop_stop_percent`), returns nothing, or has more than 0.5% of its rows unreadable.
- A failed run leaves the data as it was.
- Running it twice on the same data changes nothing and reports nothing new.
- `name_norm`: upper case, no punctuation, no legal suffix, so that DT MINING and DT MINING LLC match. Keep `name_raw` as published.
- Remote services are read-only. At least one of these allows anonymous edits: never call an edit operation. Do not open `reports.blm.gov`.

## 7. Done when

- [ ] `npm test` passes, with tests for each trap in section 4 and each rule in section 6.
- [ ] All ten services are loaded into `nvr_claimants`, and rows read equal each service's own count.
- [ ] A second run reports no changes.
- [ ] Distinct claims per state are reported beside the approximate figures in HANDOFF section 10.
- [ ] Reported per state, against `claims.claim` in `nvr` (read only): share of open claims that got a claimant, and listed serial numbers BLM does not have.
- [ ] Reported: how many of the 15,129 claims without a shape now have a section.
- [ ] Top 20 claimants listed for the owner to compare with their own knowledge.
- [ ] The work is on your branch. Commit there if the owner agrees. **Do not push.**

End with a short report: results, changes needed in shared files, open questions.

## 8. Joining the work afterwards

Done in the main session, when the owner asks:

1. Merge the branch.
2. Add the ten syncs to `src/sync/steps.js` and adjust `test/app.test.js`.
3. Run all tests, apply 006 to `nvr`, run the claimant syncs there.
4. Update `HANDOFF.md`. Ask the owner before dropping `nvr_claimants`.
