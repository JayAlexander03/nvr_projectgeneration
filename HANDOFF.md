# Handoff: NV Resources project generation app

Written 24 December 2026, at the end of the planning session, for whoever
continues the build in Claude Code. This file is self-contained: the planning
conversation and the online spec are not needed to carry on.

- Repository: https://github.com/JayAlexander03/nvresources_projectgeneration
- Online spec (same content, owner's Claude account): https://claude.ai/artifact/6EmHp9oGq5o9nRYwCJTciS
- Glossary: [CONTEXT.md](CONTEXT.md). Setup: [docs/setup.md](docs/setup.md).

## 1. What the company does and what the app is for

NV Resources generates exploration projects in the USA. It finds ground that
is open (BLM or USFS land), geologically interesting for a chosen commodity,
and near meaningful staking by other companies. It stakes claims there and
later vends them.

The app supports that workflow up to a **saved candidate**. Physical staking,
location notices, filing and vending are out of scope and stay out.

Inspirations: orefront.io (claim map and alerts), claimwatch.io (scored
exploration and land status reports), vrify.com (prospectivity).

## 2. Where things stand

| Item | State |
| --- | --- |
| Phase 0: spec, data audit, repository layout | Done |
| Database schema and reference data (`db/migrations/001`, `002`) | Written; applied cleanly on a scratch PostgreSQL 16 **without PostGIS** (geometry columns swapped out for that test) |
| Schema on the owner's PC with PostGIS | Applied and verified 24 December 2026 (PostgreSQL 16.4, PostGIS 3.4.3). See section 3 |
| State boundaries and open claims sync | Built, reviewed and run: 605,411 open claims loaded on 24 December 2026 |
| Server and Data health page | Built, reviewed and checked in the browser on 24 December 2026 |
| Other syncs, other pages | Not started |
| git | The folder is not yet a git repository. Nothing has been pushed |

### Files

| Path | Contents |
| --- | --- |
| `db/migrations/001_init.sql` | 22 tables in schemas `meta`, `claims`, `land`, `geo`, `app` |
| `db/migrations/002_reference_data.sql` | Settings, five commodities, 27 audited data sources |
| `db/migrations/003_sources_and_states.sql` | MRDS address, retired USFS sources, `land.state`, claim state basis |
| `src/arcgis.js` | Read-only ArcGIS client: paging checked against the id list, retries |
| `src/sync/run.js` | One sync at a time, recorded in `meta.sync_run` |
| `src/sync/states.js`, `src/sync/open-claims.js` | The two syncs built so far |
| `src/sync/steps.js` | List of syncs built so far; add new ones here |
| `scripts/sync.js` | `npm run sync` |
| `src/server.js`, `src/app.js` | `npm start`: pages and data API on http://localhost:3210 |
| `src/health.js` | What the Data health page shows |
| `src/sync-process.js`, `src/weekly-start.js` | Runs a sync as a separate process; starts it with the app when due |
| `public/` | Pages, plain HTML, CSS and JavaScript |
| `test/` | `npm test`; the claims tests use a scratch database in the container |
| `scripts/migrate.js` | Applies migrations once each, tracked in `meta.migration` |
| `docker-compose.yml` | PostGIS 16-3.4 container `nvr-db`, host port 5433, no password |
| `docs/setup.md` | Windows setup guide |
| `docs/Services.docx` | The owner's original list of candidate services |
| `legacy/v0.2/` | First prototype (Express, SQLite, Leaflet). Reference only; see section 9 |

## 3. Database: running

Done on the owner's PC on 24 December 2026: container `nvr-db` healthy on
127.0.0.1:5433, both migrations applied, a second run reports "database is up
to date". Verified: 10 geometry columns, all EPSG:4326, each with a spatial
index; 27 sources, 5 commodities, 13 settings.

- No passwords for now. The container uses trust authentication and is bound
  to 127.0.0.1 only. No `.env` file is needed.
- The earlier `role "nvr" does not exist` error probably came from another PostgreSQL, before the
  container existed; port 5433 keeps the app apart from anything on 5432.
- Docker names the volume `nvr_projectgeneration_nvr-pgdata`. Removing it
  (`docker compose down -v`) deletes the database; ask the owner first.

Items 1 to 4 of the Phase 1 order in section 8 are done. The next step is
item 5: townships and sections, surface management, designations, withdrawals
and the draft withdrawal rules.

Left out of the Data health page: importing a manual report export. It feeds
claimant names, so it belongs with Phase 2.

## 4. How the owner wants to work

- Refine the plan before coding; propose, recommend and ask clarifying questions freely at any stage.
- Build phase by phase, simplest features first.
- Use plugins, subagents and skills. The Engineering plugin was added in the planning session. Subagents were used for the data audit; an independent reviewer per phase was proposed.
- **The owner pushes to GitHub himself.** Do not push. Say when a build is fit to push.
- Open-source software and open data only. No paid data or services.
- One user: a geologist who is also the administrator. No logins or roles.
- Runs on the owner's Windows PC first (project at `D:\Projects\nvr_projectgeneration`); cloud later.
- No passwords for now.

## 5. Decisions

| Topic | Decision |
| --- | --- |
| Where the app stops | At a saved candidate |
| Geography | AZ, CA, CO, ID, MT, NV, NM, OR, UT, WA, WY |
| Commodities at launch | Gold, silver, copper, rare earth elements, fluorite |
| Sync | Weekly; runs at app start when the last sync is more than 7 days old; every sync keeps dated history |
| Scores | Two separate scores per grid cell and commodity: prospectivity and availability |
| Prospectivity (v1) | 60% MRDS points matching the commodity (commod1 to commod3), 40% recent staking within 5 km. Weights are editable |
| Competitor staking | Raises prospectivity of neighbouring ground, weighted by claimant tier: large tracked company 3, other tracked company 2, untracked company 1, Private Individuals 0.5 |
| Large company | Market capitalization above US$100 million |
| Availability | Share of the cell that is open land and not covered by an active claim |
| Active claims | Never available; candidates must not overlap them. A quarter-quarter touched by any active claim footprint counts as claimed |
| Open land | BLM surface, USFS surface, Wilderness Study Areas (a note is shown on candidates inside one) |
| Private land | Shown by default, flagged "possible, not recommended" |
| Excluded land | Designated wilderness, national monuments, national conservation areas and similar units, Areas of Critical Environmental Concern, other designations that bar mining, withdrawals, undetermined surface manager, every other surface manager |
| Withdrawals | Closed by a rule table of withdrawal type and status (`land.withdrawal_rule`), drafted by the app and reviewed by the geologist before Phase 1 ends; pending applications count as closed |
| Mineral estate | **Left out.** Surface management only. State mineral-estate layers exist (WY, NM, UT, USFS) and are parked for a later phase |
| Grid by zoom | Township, then section, then quarter-quarter. Townships and sections are scored during sync; quarter-quarters on demand |
| Candidate unit | Quarter-quarter section (40 acres), shown only when outlining candidates |
| Unsurveyed townships | The app builds an approximate 40-acre grid, labelled approximate |
| Candidate statuses | Candidate, Reviewing, then Project or Rejected; changed manually; comments on each candidate |
| Claimant names | Company names shown; masked claimants shown as "Private Individuals" |
| New claims without a name | Show an inferred owner (from claim-name stem and adjacent claims), labelled inferred, until a source confirms |
| Company ranking | By activity and by market capitalization; the geologist maintains the company and ticker table, prompted by the app |
| Activity window | Last 90 days by default, 12 months as a toggle |
| Activity history | From each claim's location date, so past years show from day one |
| Alerts | In-app only |
| Deposit types | Not modelled |
| Later inputs | USMIN and the geochemistry database |
| Prototype | Rebuilt cleanly; v0.2 kept in `legacy/v0.2` |

## 6. Pages

| Page | What it shows | Main actions |
| --- | --- | --- |
| Explorer | Main map: claims, land status, MRDS points, scored grid that refines with zoom | Pick commodity, toggle layers, outline quarter-quarters, save a candidate |
| Activity | Hotspot map of new claims across the 11 states, plus Notices and Plans of Operations | 90 days or 12 months, time slider, filter by claimant or claim type |
| Companies | Stakers ranked by recent activity and market capitalization; a profile per company | Tag unmatched claimants to a parent company and ticker |
| Candidates | Saved areas as a pipeline, each with scores, land status, neighbouring claimants | Change status, comment, export outline |
| Falling open | Claims recently closed or past their next payment date, ranked by prospectivity of the ground | Open in Explorer, save as candidate |
| Commodities | Priority list, MRDS aliases, critical-mineral status, weights | Edit weights and aliases |
| Data health | Last sync per source, counts, snapshot dates, warnings | Run a sync, import a manual report export |

## 7. Architecture

A local web application, all open source, on one PC.

| Part | Tool | Job |
| --- | --- | --- |
| Database | PostgreSQL 16 with PostGIS (Docker) | Every source, dated history, scores, candidates, company table |
| Sync | Node.js scripts | Page through each remote service, load, compare with the last sync, recompute township and section scores |
| Server | Node.js with Express | Pages, data API, vector tiles straight from PostGIS (`ST_AsMVT`) |
| Front end | MapLibre GL JS | Map and pages (Leaflet struggled at this volume) |
| Base maps | OpenStreetMap, USGS topographic tiles | Background |
| Market data | A free quote source, refreshed during sync | Market capitalization; best effort, shown with its date |

The central design rule: **never query a government server at map time.**
Everything is copied into the local database first.

## 8. Phases

| Phase | Delivers | Acceptance check |
| --- | --- | --- |
| 0. Foundations | Spec, data audit, repository layout | Done |
| 1. Land and claims base | Claims, land status and grid for 11 states in the database; Explorer map; Data health page | Claim counts per state match BLM's service; availability agrees with hand checks on 20 sample sections |
| 2. Claim monitoring | Claimant enrichment, inferred owners, Activity, Companies and Falling open pages | A week's new claims match BLM's service; top 20 stakers match a manual tally |
| 3. Prospectivity | MRDS load, aliases, both scores at township and section level, Commodities page | Known districts for each commodity rank in the top tier |
| 4. Candidates | Quarter-quarter outlining, on-demand scoring, Candidates page with report and export | A candidate can be outlined, saved, reopened and exported without overlapping an active claim |
| 5. Later | USMIN, geochemistry, mineral estate, cloud | Scoped when Phase 4 is in use |

Suggested order inside Phase 1:

1. Database running on the owner's PC (section 3).
2. A shared ArcGIS paging helper (section 10), with tests.
3. Sync BLM open claims into `claims.claim`; record `meta.sync_run` and `claims.claim_event`.
4. Data health page (server skeleton plus one page).
5. PLSS townships and sections; surface management; designations; withdrawals and a draft `land.withdrawal_rule` for the geologist to review.
6. Explorer map with vector tiles.

## 9. What was wrong with the v0.2 prototype

Do not reuse its data access code.

- The watchlist queried fields `STATE`, `DISPOSITION`, `CSE_NO`, which do not exist on BLM's service (the real ones are `GEO_STATE`, `CSE_DISP`, `CSE_NR`), and read at most 2,000 rows per state. It likely never returned real data, and claimant was always saved empty.
- Openness was hard-coded to full; no land status was checked.
- The MRDS ArcGIS service it used has only commodity codes, with no `commod1` to `commod3`, state or coordinates.
- SQL `where` strings were built by concatenating user input.
- Its critical-minerals list was a hard-coded 30; the 2025 list has 60.

## 10. Data sources and audit findings

All 27 sources, with addresses, are in `meta.source`
(`db/migrations/002_reference_data.sql`). Audited 24 December 2026, read-only.

### Rules for every remote service

- **Read only.** Never call an edit operation. At least one CLAIMS service allows anonymous edits; that is a reason for sanity checks, not a facility to use.
- **Do not scrape `reports.blm.gov`.** It blocks automated access. It is the manual fallback only.
- ArcGIS services cap each request at 2,000 rows. Page with `resultOffset` and `resultRecordCount`, ordered by object id.
- Resolve CLAIMS layers **by name**, not by id: ids differ per state (1, 4, 7, 10, 13, 16, 19, 22, 25).
- Keep a dated copy of everything; stop a sync when a source loses more than 10% of its rows (`meta.setting`).

### BLM claims (main source)

| Layer | Count | Notes |
| --- | --- | --- |
| MLRS Mining Claims, Not Closed, layer 0 | 605,411 | Polygons. Fields: `CSE_NR`, `LEG_CSE_NR`, `CSE_NAME`, `BLM_PROD`, `CSE_DISP`, `CSE_META`, `RCRD_ACRS`, `SF_ID`, `Created`, `Modified`. No claimant, no location date, no state |
| MLRS Mining Claims, Closed, layer 0 | 77,902 | Same fields. Only claims closed in the last year |
| Locatable Notices, layer 0 | 1,258 | Operator in `CUST_NM_SEC`; commodity in `CMMDTY`; dates `EFF_DT`, `EXP_DT` |
| Locatable Plans of Operations, layer 0 | 1,122 | Same schema as Notices |

- `Created >= DATE '2026-12-01'` works in a where clause (returned 5,762). Use `Created` and `Modified` for incremental sync.
- `CSE_DISP` values: Active, Appeal - Stay Granted, Draft, Filed, Interim, On Appeal, Pending, Submitted, Under Review. Casing is inconsistent; so is `BLM_PROD`.
- State must come from geometry or the `CSE_NR` prefix.
- BLM maps most claims to the quarter section, so footprints are not true claim outlines. `CSE_META` holds the legal land description.
- The older `Mining_Claims/MiningClaims/MapServer/1` has a `LOC_DT` field that is empty on every record. Not used.
- Notices and Plans use a doubled serial prefix (`AZAZ105877847`).

### Claimant names (Nevada Division of Minerals)

No BLM map service carries claimant names. They come from claim-listing
services published by the Nevada Division of Minerals, which builds them from
BLM's public "Serial Number Index" report.

| Service | Listing rows | Distinct claims (approx.) | Newest location date | Masked rows |
| --- | --- | --- | --- | --- |
| Nevada (`ArcOnlineNvStateClaims`, layer 1) | 654,146 | 277,931 | 15 Nov 2026 | 4.4% |
| Arizona | 144,353 | 64,712 | 30 Nov 2026 | 7.5% |
| Utah | 118,427 | 43,381 | 17 Nov 2026 | 3.8% |
| Wyoming | 113,245 | 43,960 | 13 Oct 2026 | 12% |
| Idaho | 111,134 | 41,659 | 3 Dec 2026 | 9% |
| Montana | 80,861 | 29,148 | 30 Nov 2026 | 12.5% |
| California | 57,532 | 27,697 | 17 Nov 2026 | 28% |
| Colorado | 32,225 | 12,951 | 22 Nov 2026 | 23% |
| New Mexico | 31,854 | 14,646 | 18 Nov 2026 | 9% |
| Oregon and Washington | 26,542 | 12,827 | 14 Nov 2026 | 23% |

- Common fields: `Serial_Number`, `Claim_Name`, `Claim_Type`, `Claimant`, `Customer_Id`, `Case_Disposition`, `LocDate` (true date), `Date_Of_Location`, `Next_Pmt_Due_Date`, `MTRS`, `Subdivision`, `County`, `Lead_File_Number`, `Acres`, `QSecID`.
- `Serial_Number` equals BLM's `CSE_NR` (tested on UT106873775). That is the join.
- **One claim is several rows**, one per section or quarter it touches (2.1 to 2.7 rows per claim). Always deduplicate on serial number.
- Masked claimants are the literal `XXXXXXXXXX` in both `Claimant` and `Customer_Id`, so masked people cannot be told apart. Show as "Private Individuals".
- `Customer_Id` is text, sometimes with a stray `.0`; one company can hold several ids, and names vary (DT MINING, DT MINING LLC). Company grouping needs name normalisation as well as ids.
- All ten services were last refreshed around 6 December 2026. The schedule is not published. Expect a lag of weeks behind BLM.
- No live claimant layer includes closed claims. From the first sync, keep the last known holder of every claim (`claims.claim_holder` rows are never deleted).
- A frozen historic layer (March 2025, 5,309,388 rows, 4,600,981 closed) has `Claimant`, `Location_Date`, `Closed_Date` but no `Customer_Id`. One-time load for history. Heavy ordered queries on it fail; page by object id.
- Washington claims sit inside the Oregon service with no state flag (`AdminState` is OR). Montana's service includes South Dakota. Assign state from geometry.
- Nevada stores `Date_Of_Location`, `Next_Pmt_Due_Date` and `Acres` as text (M/D/YYYY). Use `LocDate`.
- Idaho contains a location date in 2027. Reject future dates.
- Per-state `*_BLM_Notices_and_Plans` services also exist, with `Customer_Name_` and `Commodity`, and include closed cases.

### Land status

| Source | Finding | Consequence |
| --- | --- | --- |
| BLM Surface Management Agency, layer 1 | Field `ADMIN_AGENCY_CODE`, 33 values: BLM, USFS, PVT (private), UND (undetermined), NPS, FWS, BIA, DOD, ST, LG and others | BLM and USFS open; PVT flagged; all else excluded, UND included |
| Same | 10 to 303 features per western state, each a very large merged polygon; `ADMIN_ST` is the BLM administrative state (no WA value) | Subdivide polygons at load (`ST_Subdivide`); filter by geometry, not `ADMIN_ST`; bulk geodatabase preferred |
| BLM PLSS CadNSDI | Layer 1 townships (85,984), layer 2 sections (2,773,890, no state field: filter `PLSSID LIKE 'NV%'`), layer 3 second division (27,366,361; Nevada alone 1,394,970) | Bulk download for sections; quarter-quarters only on demand |
| Same | 40-acre quarter-quarters exist only in surveyed townships; unsurveyed ones return whole sections; lots and remainders are irregular | Build an approximate grid where missing (`land.quarter_quarter.is_approximate`) |
| BLM MLRS Withdrawals | **Layer 1**, not 0. 49,626 records, 6,908 authorized, about 100 product types (`CSE_TYPE_NR`) | Small enough to page |
| Same | `SEG_MIN` (mineral segregation) is empty on 87% of records; revoked, expired and pending cases are present (`CSE_DISP`, `CSE_DISP_ACTION`) | Closure decided by `land.withdrawal_rule` |
| Same | Product 232113 "Forest Service National Forests" is the forest reservation itself | Must **not** close land, or all forest land is excluded |
| BLM `lands/BLM_Natl_NLCS_WLD_WSA` | Layer 0 wilderness, layer 1 Wilderness Study Areas; generalized boundaries | Wilderness closes land; study areas stay open (`closes_land = false`) |
| BLM `lands/BLM_Natl_NLCS_NM_NCA_poly` | 42 records mixing monuments with conservation areas and similar (`sma_code`) | All excluded |
| BLM `lands/BLM_Natl_ACEC` | Listed, fields not inspected | Excluded by decision; inspect first |
| USFS services | Base path is `https://apps.fs.usda.gov/arcx/rest/services/EDW` (**`arcx`**, not `arcgis`) | Ownership, wilderness, withdrawals (3,113), other designated areas |
| USFS withdrawals | No field saying which mineral laws are closed | Same rule-table approach |

Bulk downloads worth confirming first, because paging these is slow: the USFS
FSGeodata Clearinghouse (`https://data.fs.usda.gov/geodata/edw/datasets.php`),
and the data.gov listings for BLM PLSS, surface management and the
full-resolution wilderness layers. Their download addresses were found by
search but not opened.

### MRDS

- USGS stopped systematic updates in 2011. Load once from `https://mrdata.usgs.gov/mrds/mrds-csv.zip` (23 MB, 44 fields, 304,632 records worldwide). Record the download date.
- Commodity spellings: `Gold`, `Silver`, `Copper`, `REE`, `Fluorine-Fluorite`.
- Each of `commod1`, `commod2`, `commod3` is a comma-plus-space separated list (`Gold, Lead, Copper, Silver`). Split into whole tokens; substring search gives false matches. `geo.mrds.commodities` holds the tokens.
- `dev_stat` values: Producer, Past Producer, Prospect, Occurrence, Plant, Unknown. Useful for weighting.
- 7.3% of records lack a first commodity; about 4,000 lack reliable coordinates; the same mine can appear twice (`geo.mrds.duplicate_of`).
- Score MRDS at township and section level only; its positions are not good to 40 acres.
- The spellings and formats above were seen in a Nevada republication of MRDS, not the USGS file. Confirm on first load.

### Critical minerals

The 2025 US list has 60 entries. Silver, copper, fluorspar and the rare
earths (as individual elements) are on it; gold is not. Recorded in
`app.commodity.is_critical`.

### Re-checked from the owner's PC, 24 December 2026

- All 21 BLM and claim-listing ArcGIS sources answered. Counts match the audit for open claims (605,411), closed claims, Notices, Plans, withdrawals, Nevada listings and the historic layer.
- Open claims: a 2,000-row page with geometry takes about 2.5 seconds and is 2 to 3 MB, as fast at offset 600,000 as at 0. The full layer is 303 pages. In both pages sampled, 10 of 2,000 claims had no geometry.
- Surface management holds 421,397 features, but 420,275 are Alaska; the western states total 602. Always filter Alaska out.
- PLSS layer 0 is State Boundaries, a possible source for assigning state from geometry.
- ACEC has two layers: 0 designated, 1 historic. Use 0.

### Replacements for the unreachable servers, 24 December 2026

**USFS surface** comes from the BLM Surface Management Agency layer
(`ADMIN_AGENCY_CODE = 'USFS'`), by the owner's direction. No USFS server is needed for it.

**USFS withdrawals and designations** are in the BLM withdrawals layer already
in use. Authorized records: 232107 wilderness (199), 232109 national monument (5),
232110 wild and scenic river (104), 232111 watershed (14), 232112 national
recreation area (38), 232170 miscellaneous (1,341). Product 232113 (759) is the
forest reservation itself and must not close land. How complete these outlines
are has not been checked. For a cross-check, the Forest Service publishes 451
wilderness areas on ArcGIS Online (a dated snapshot):
`https://services1.arcgis.com/gGHDlz6USftL5Pau/arcgis/rest/services/RoadlessDEIS_WildernessAreas_20260123/FeatureServer/0`

**MRDS** comes from the USGS's own ArcGIS Online service, "Compact Version":
`https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Mineral_Resources_Data_System_MRDS_Compact_Version/FeatureServer`

- Layer 0 holds 304,632 points, the same count as the USGS bulk file: `DEP_ID`, `SITE_NAME`, `DEV_STAT`, `URL`, `CODE_LIST`, `Grade` (record quality). No duplicate `DEP_ID`. About 166,690 fall in a box around the western states.
- Table 10 holds 489,082 commodity rows, joined on `Record_ID` = `DEP_ID`: `Commodity_name`, `Commodity_code`, `Importance` (Primary, Secondary, Tertiary). One row per commodity, so nothing needs splitting.
- Names match `app.commodity.mrds_aliases` exactly. Rows worldwide: Gold 84,406, Silver 50,654, Copper 44,936, Fluorine-Fluorite 4,136, REE 1,388.
- No state field; assign state from geometry. The same mine can still appear under two `DEP_ID`s.
- Published copy last edited May 2023. MRDS itself stopped systematic updates in 2011.

### First claims load, 24 December 2026

- 605,411 claims stored, equal to BLM's total. Counts by serial prefix equal BLM's for every state.
- By assigned state: NV 288,270; AZ 65,652; WY 49,398; UT 45,840; ID 42,345; CA 29,274; MT 21,010; NM 14,851; CO 14,292; OR 11,554; WA 2,638. The rest (20,287) are in AK, SD, AR and NE.
- Washington claims carry the prefix OR and South Dakota ones MT, so always use `geo_state`, not the serial number.
- **15,129 open claims (2.5%) have no shape**: WY 8,550 (17% of the state), MT 2,453 (12%), CA 1,256, NV 1,066, others fewer. A map or overlap test cannot see them, so their ground would look open. About 4,400 have a land description with township and section and can be placed once PLSS sections are loaded; about 10,700 cannot be placed from BLM's layer.

How the sync protects the history:

- The first load logs no events. Later runs log new, changed, closed and reopened claims.
- It stops, changing nothing, if the source lists over 10% fewer claims than stored, or if over 0.5% of listed records cannot be read.
- A claim is closed only after BLM is asked for it by serial number and does not return it.
- A claim that loses its shape at the source keeps the last known one.

The server listens on 127.0.0.1 only, refuses other host names, and starts a
sync only for requests from its own pages. Port 3210 is used because another
program on the owner's PC uses 3000.

### Not verified

- `mrdata.usgs.gov` accepts a connection but sends nothing. No longer needed for MRDS (see above); USMIN in Phase 5 may still need it.
- `apps.fs.usda.gov` and `data.fs.usda.gov` do not accept connections from the PC. No longer needed (see above).
- Bulk download addresses for PLSS, surface management, wilderness.
- The refresh schedule of the claimant services and the rule for masking.
- Distinct-claim counts (the server does not always honour distinct counts); recompute at load.
- How many Oregon-service rows are Washington claims.

## 11. Open items

- [x] Database up on the owner's PC with PostGIS; migrations applied (section 3).
- [ ] `git init` and first commit by the owner, now that the migration has succeeded. The current tree is fit to push.
- [ ] Draft `land.withdrawal_rule` from the product codes in the withdrawals layer; geologist reviews it.
- [ ] Confirm which Areas of Critical Environmental Concern actually bar mining. Excluding all is the cautious default; many remain legally open. The owner was told and has not changed the decision.
- [ ] Wilderness Study Areas are open by the owner's decision although their surface limits are stricter than most ACECs. Flagged to the owner; no change requested.
- [x] Migration 003: `usgs_mrds` points at the ArcGIS Online service; the four `usfs_*` sources are retired.
- [ ] Claims without a shape: place those with a usable land description on PLSS sections before any availability score is computed, and show the rest as a count per state. Look for a location in the claimant listings (`MTRS`, `QSecID`).
- [ ] Cross-check BLM's 232107 wilderness outlines against the Forest Service wilderness areas.
- [ ] Re-check the rest of "Not verified".
- [ ] Choose a free market-capitalization source; many juniors list in Toronto or Sydney, so coverage will be partial.
- [ ] A scheduled database backup to a second drive; the PC is the only copy.

## 12. Risks to keep in view

| Risk | Mitigation |
| --- | --- |
| The claimant services are run by one state agency with no published schedule or terms | Local history; manual import of the BLM report as fallback |
| Claimant data lags BLM by weeks | Inferred owner, labelled |
| Claim footprints are quarter sections | Conservative availability, clear labelling, field verification outside the app |
| MRDS is old and uneven, thin for rare earths and fluorite | USMIN, rare earth occurrences, geochemistry in Phase 5 |
| The app says "likely open", never "confirmed open" | Keep that wording everywhere in the interface |
