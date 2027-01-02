# Handoff: NV Resources project generation app

Read this first. It holds the purpose, the state of the app, every decision in force, the rules for sources and the
open items. Last checked against the code and the database on 1 January 2027. The dated build reports, with what was
measured and why, are in [docs/history.md](docs/history.md): read a part of it when a topic needs it (section 10 lists
the headings). Where the two differ, this file wins. Dates without a year are of 2026.

- Repository: https://github.com/JayAlexander03/nvr_projectgeneration
- Online spec (the first plan, owner's Claude account; not needed to carry on): https://claude.ai/artifact/6EmHp9oGq5o9nRYwCJTciS
- Glossary: [CONTEXT.md](CONTEXT.md). Setup: [docs/setup.md](docs/setup.md).

**Keep this file short.** A build report goes to docs/history.md; a decision goes into section 5 here, replacing the one it changes.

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

All five phases are built and loaded with real data, and so are the changes the owner asked for since: two rankings in
place of one score, seven views of the Explorer, the Rules page, the Activity page, simpler pages, and naming holders by hand.
The daily work takes three pages: Explorer, Activity, Candidates.

On 1 January 2027 the database (10 GB) held 606,129 active claims, 585,793 of them in the 11 states; 34,966 townships and
1,171,897 sections; 46,984 withdrawal cases of BLM and 2,969 of the Forest Service; 88 sources in use.

**What has hardly been used yet:** no candidate is saved, no setting of the Rules page was ever made, no holder was named by
hand, and all 247 companies are still provisional. The last steps of the workflow are tested, not lived with.

### Files

What a file does stands in the comment at its top. A table of every file and migration up to December is in
docs/history.md, "Section 2, Where things stand".

| Path | Contents |
| --- | --- |
| `db/migrations/` | Schemas `meta`, `claims`, `land`, `geo`, `app`; applied in name order, never edited once applied. Settings with their meaning are in `meta.setting`, sources with address and terms in `meta.source` |
| `scripts/` | What `npm run` starts: start, migrate, sync, backup, restore, geophysics, companies, the two checks |
| `src/sync/steps.js` | Every sync step in running order, with what it follows (`after`); add new ones here. `src/sync/` has one file per source or calculation |
| `src/weekly-start.js`, `src/sync-process.js`, `src/sync/run.js` | What is due, the sync as a process of its own, one sync at a time recorded in `meta.sync_run` |
| `src/arcgis.js`, `src/hub.js`, `src/sciencebase.js`, `src/download.js` | The read-only clients |
| `src/app.js`, `src/server.js` | Routes, and the server on http://localhost:3210 |
| `src/tiles.js` | What each tile layer holds; built with `ST_AsMVT`, kept in memory until a sync or edit changes the data |
| `src/explorer.js`, `src/ranked.js`, `src/staking.js`, `src/falling-open.js`, `src/past.js`, `src/samples.js`, `src/geophysics.js` | What the Explorer asks for besides tiles: reports, rankings, lists. The search box is `src/find.js` and `src/find-place.js` |
| `src/sync/targets.js`, `src/sync/lands.js` | Evidence, open ground, closeness and blocks; the view Open ground and lands |
| `src/land-rules.js`, `src/rules-page.js`, `src/area-source.js` | The owner's settings laid over the land; the Rules page; own areas |
| `src/cells.js`, `src/candidates.js`, `src/export.js`, `src/legal.js`, `src/unmapped.js` | The 40-acre cells, candidates, their files with the legal description and county in them, withdrawals without an outline |
| `src/activity.js`, `src/sync/activity.js`, `src/namings.js` | The Activity page, its rows, and holders named by hand |
| `src/companies/` | Companies, tags, the review file |
| `public/explorer.js`, `public/views.js`, `public/colours.js` | The map page; what each view offers and its usual settings; every colour the map shares |
| `public/` | One page each: HTML, CSS and JavaScript without a build step; the small files are parts shared between them |
| `test/` | `npm test`. All but a few make a scratch database of their own (`test/helpers/scratch-database.js`) and never touch `nvr` |
| `data/` | Geophysics pictures, sync log, log of errors, sample exports; not in git and not in the backup |
| `docs/` | Setup guide, this project's history, and the reviews and surveys cited below. `docs/Services.docx` is the owner's own list of services |

## 3. Database: running

PostgreSQL 16 with PostGIS 3.4 in the Docker container `nvr-db`, host port 5433, database `nvr`.

- No passwords for now. The container uses trust authentication and is bound
  to 127.0.0.1 only. No `.env` file is needed.
- Docker names the volume `nvr_projectgeneration_nvr-pgdata`. Removing it
  (`docker compose down -v`) deletes the database; ask the owner first.
- **Backup:** Windows copies the database every day at 12:30 to `D:\Backups\nvr_projectgeneration`. Candidates, comments,
  companies, settings and the history of syncs exist nowhere else. `npm run restore` always makes a new database.
- **Sync:** the app looks at start and every half hour for what is more than 7 days old, and Windows looks daily at 13:30
  (`npm run sync:schedule`). A whole weekly round takes about 50 to 60 minutes. `npm run sync` reads everything, due or not.
  `NVR_AUTO_SYNC=off` in `.env` starts the app without a sync.
- **Start:** `npm start`, or the shortcut on the desktop (`npm run shortcut` makes it), starts Docker, the database and the app.
  Pending migrations are applied then, after a backup, up to the first one that is not committed to git; `npm run db:migrate` applies any.
  The sync that Windows starts does the same (owner, 2 January 2027) while the app is closed. It refuses, and Data health says so, while the app is open
  (on its own port: a copy on 3211 is not seen, so close it before you commit a migration), while any migration is unfinished, or when Git cannot tell.
- **Messages on every page:** a red line when the code on disk or the database is newer than the running app, and a mark beside
  Data health for old claims or closures, a sync that stopped and was not made good (`isMadeGood` in `src/health.js`), no recent backup or an unfinished migration (`src/app-state.js`). Smaller warnings stay on Data health.
- **Run sync** reads what is due or failed; "Read everything again" is inside Sources. What rests on a source that failed is not worked out again.
- **Code under work is live code:** the sync that Windows starts runs the files in this folder as they are. On 31 December it
  stopped halfway because new code met a database without its migration. Windows now applies a migration once it is committed,
  so commit one only when it may run on the real data, and together with its code.
- To try something, start a second copy on port 3211, which starts no sync (`app-check` in `.claude/launch.json`).
- Do not copy the database with `CREATE DATABASE ... TEMPLATE nvr STRATEGY FILE_COPY`: it crashed the server once. Use `npm run restore`.
- The container shares 1 GB between database workers (`shm_size` in `docker-compose.yml`). With Docker's own 64 MB large counts failed with "No space left on device".

## 4. How the owner wants to work

- Refine the plan before coding; propose, recommend and ask clarifying questions freely at any stage.
- Build step by step, simplest first. The owner looks after each step, and says go for the next or for several at once.
- Use plugins, subagents and skills. Each larger build is reviewed by independent readers against the raw data before it counts as done.
- **The owner pushes to GitHub himself.** Do not push. Say when a build is fit to push.
- Open-source software and open data only. No paid data or services.
- One user: a geologist who is also the administrator. No logins or roles.
- Runs on the owner's Windows PC (project at `D:\Projects\nvr_projectgeneration`). Hosting is not built; what it would need is in docs/setup.md.
- No passwords for now.
- He judges ground by eye on the map, wants little text, and wants nothing lost when a page is made simpler (section 6, "Rules for every page").
- Claude has no part in keeping the data fresh: the app and Windows do it.

**Ruled out, or not to be offered again unless the owner brings it up**

- Daily metal prices: monthly is enough (26 December). The step for the Central Bank of Chile stays built and off.
- More detailed geologic maps, 1:250,000 and finer, and scans: "not now" (28 December). What was found is in the history.
- The 2019 copy of Wyoming's mine list: wait for the survey's own website (26 December).
- Measuring how much open ground BLM's sales, exchanges and classifications would close (27 December).
- A copy of the backup in another place: offered, declined for now (25 December).
- Asking BLM whether rare earths are metals: decided, they are (26 December).
- A printable report of a candidate; only KML, GeoJSON and Shapefile (25 December).
- Background maps other than OpenStreetMap (25 December).
- A report per township, lists of the 20 busiest townships, and a filter by state on the Explorer: dropped (28 December).
- Guessing a place for claims BLM gives no location for (28 December).
- Values read from the geophysics pictures, or any ranking by them: pictures only, for now (28 December).
- Only if the owner asks: detailed airborne surveys, and a view of its own for evidence.

## 5. Decisions

Who decided and when stands in brackets; without them it is a default of the app, which the owner can still change.

**Scope and data**

| Topic | Decision |
| --- | --- |
| Where the app stops | At a saved candidate |
| Geography | AZ, CA, CO, ID, MT, NV, NM, OR, UT, WA, WY |
| Commodities | At launch gold, silver, copper, rare earth elements, fluorite; others are added on the Commodities page, by price, market and the critical minerals list (owner, 26 December). At most 25 followed at once |
| Sync | Weekly and by itself; keeps dated history of claims, holders, listed sections and withdrawals. The land tables are replaced each time |
| No government server at map time | Everything is copied first, background tiles included: OpenStreetMap is the only background (owner, 25 December). One exception: the 40-acre cells of a township are copied from BLM the first time the geologist outlines there, then kept |
| Sources | Public ones only. The state mine lists beside the owner's own list of services stay, and more state survey data is welcome (owner, 26 December) |
| Map library | MapLibre GL JS from npm, served by the app; nothing from a CDN |
| No district bias | Ground is judged blind, from the loaded evidence only (owner, 25 December). No list of known districts may feed a ranking. `docs/known-districts.csv` is read only by `npm run check:districts`; Arizona's districts are shown, never used |
| Deposit types | Not modelled |
| Prototype | v0.2 is only in git history (owner, 26 December) |

**What counts as open**

| Topic | Decision |
| --- | --- |
| Likely open | Open land under no closing area, closing withdrawal or active claim. Never "confirmed open". What the map and the lists go by is the open ground of Ranked ground (`app.section_open`) |
| Doubtful ground | **Open unless a map service shows it closed** (owner, 26 December). Where only an order or the Master Title Plat could tell, it stays open with the warning "May not be open", and the geologist decides. Do not turn such a doubt into a closure again |
| Open land | BLM surface, USFS surface, Wilderness Study Areas with a note, although their surface limits are strict (owner) |
| Private land | Shown, flagged "possible, not recommended"; its cells can be picked for a candidate |
| Excluded land | Designated wilderness, national monuments, national conservation areas and similar units, Areas of Critical Environmental Concern, other designations that bar mining, withdrawals, undetermined surface manager, every other surface manager |
| ACECs | All closed, by the owner's caution and not by law (24 December); the Rules page can open one |
| Withdrawals | Closed by a rule table of type and status (`land.withdrawal_rule`) and by the case's own segregation field; pending applications count as closed. Old Status Records do not close land (owner, 24 December). Type 232113 is the national forest itself and must never close. Power sites stay open, licensed or unclear power projects close; stock driveways and the 1947 oil and gas withdrawal in Wyoming are open (owner, 26 December) |
| BLM's wilderness cases | Close all they outline, also beyond the true boundary (owner, 26 December) |
| Closed except to metals | Open to every commodity (`app.commodity.is_metal`). Rare earths and scandium are metals without a warning (owner, 26 December). Fluorite, and others the government may not call metals, carry a warning |
| National Forest areas | Monuments, recreation areas and the like close only where a law does so, area by area (`land.area_law`; owner, 26 December). A new one is reported and stays open until its law is read |
| Wild rivers | Federal land within a quarter mile of a river classed wild is closed; scenic and recreational ones only where their own law says so (`land.river_law`) |
| Las Vegas Valley | Closed by Public Law 105-263. Layer 0 of the same service, rural areas, is not: do not load it |
| Acquired land | A warning, never a closure: acquired surface is not acquired minerals. It answers the national grasslands |
| Mineral ownership | Shown, and changes no availability (owner, 25 December). Federal land whose map shows no claimable minerals is flagged and stays open. Where nothing is mapped it says "not known", never "none" |
| Private land over federal minerals | Its own category: can be picked with a warning, never likely open. A tick, not a view (owner, 29 December). In NV, AZ, CA and ID worked out from land patents; there it only proves where the minerals are federal |
| California's undetermined land | Stays closed and cannot be picked (owner, 26 December), except over such a patent, where it counts as private |
| Settings of the Rules page | Special replaces State, State replaces National. Of different layers on one ground the strictest wins, unless an own area or a Special setting decides its ground. What a law closes for good is locked; what one closes in a named place goes no further than Conditional. The app's own reading of a named area stands above a State setting |
| Withdrawals without an outline | In no figure and on no map, so told: in the report of the townships they name, and there the answer is not green where one names the section |

**Claims and who holds them**

| Topic | Decision |
| --- | --- |
| Active claims | The words everywhere in the app, never "open claims" (owner, 27 December). Ground a claim takes up is never available. A claim counts on a quarter-quarter from 0.1 acre (owner, 25 December) |
| Claimed ground | A true outline (at most 1.3 times the recorded acres) closes exactly itself. Of a quarter section BLM only names, the acres of its claims are taken off and the rest is "partly claimed": ranked just below free ground in blocks of its own, saved with a warning (owner, 27 December). No made-up grid of claims |
| Claims without a shape | Placed on the section BLM's land description names, else the one their listing names, drawn dashed and called approximate; the whole section counts. Those that cannot be placed are counted per state on Data health |
| Claimant names | Company names shown; masked claimants are "Private Individuals", never counted as persons. A source that names people BLM masks (Alaska, New Mexico) is masked by the app too |
| Which source names the holder | A listing wins over the owner's naming, that over what the app infers. BLM's Alaska and New Mexico lists only fill claims no listing names. The records of March 2025 tell only who held closed claims, never what is active |
| Inferred owner | From claims with the same name stem in the same township, at least two and 90% agreeing; always labelled. A second method, by adjoining claims, is built and off: right 79% of the time |
| Naming by hand | The owner looks one claim of a staking up at BLM: that one is confirmed, the rest inferred from it. An earlier prefix is only a suggestion. Nothing is overwritten: a name is undone first. Optional work |
| A claim with several holders | Counts once, under its lead holder, the one of the highest tier; a named holder beside a masked one is shown with "and Private Individuals" (owner) |
| Tiers | Large tracked company 3, other tracked 2, untracked or unknown 1, Private Individuals 0.5; large means above US$100 million. They weigh in the closeness ranking only, as a darker shade: distance comes first |
| Companies | Start from `docs/claimant-company-review.csv`, checked twice against filings (owner, 26 December). The owner's word stands: a reload never undoes it, covers later spellings of a name, and a deleted company does not come back. Market value and website are typed by hand, with a date. NEDEEL is not looked up: the owner knows it |
| Company ranking | By new claims, active claims or market value; grouped by parent company; Private Individuals outside the ranking. Alaska counts here and in the search only |
| Two dates | "New" goes by the day BLM entered the claim, two to three months after location. Location dates are for history. Every view says which it uses. BLM loaded its older records in January 2021, so an entry date before that means only "older" |
| Counting back | New claims count from the last copy of the claims (`CLAIMS_DAY`), not from today. Payments due and closed claims go by today |
| Claims closed or overdue | Two lists kept apart, both worded as likely (owner, 25 December). BLM publishes no closing date and no reason: "about", from its last change of the record. No active claim does not mean open |

**Evidence and ranking**

| Topic | Decision |
| --- | --- |
| Evidence | Yes or no, never a grade, since good ground can show little at the surface. Three kinds within 2 km, each counted once: a mineral record, geochemistry in the upper half of its kind, a known deposit (owner, 27 December). Not detected never counts |
| Samples | Rock and soil are evidence; stream sediment and heavy concentrates only support, because water carried them: they lift nothing on their own. The Rules page changes that (owner, 27 December) |
| Out of what there can be | No gold deposit is on the USGS list, so gold reads "2 of 2 possible kinds" |
| Two rankings, never mixed | Evidence, or closeness to recent claims: touching, then up to 1, 2.5 and 5 km, for claims entered in the last 30, 90 (usual) or 180 days or 12 months (owner, 27 December). The prospectivity score of 60% records and 40% staking, and its weights, are retired |
| Near new claims | In the evidence ranking, a filter that only hides ground: rank, colour and room stay (owner, 29 December). Up to 1 km is the usual setting since 1 January 2027, because staking by others is part of the aim; "show all evidence" is the other choice. New claims count only in a staking of 5 claims or more (`activity_least_claims`) or of a tracked company, everywhere the app speaks of near: also in the closeness ranking, the report and the candidates (owner, 2 January 2027). Recent staking still draws every claim |
| Claims named elsewhere | Where BLM's land description names a section and BLM draws the claim elsewhere, a red warning in the report, while outlining, on the candidate and in its files. It closes no ground (owner, 2 January 2027) |
| Blocks | Ranked ground side by side, split at township lines. Shown from room for 20 full lode claims of 20.66 acres; the number can be changed on the map |
| Best blocks in view | Up to 20, by kinds of evidence, then free before partly claimed, then room. Distance to new claims stands beside each and orders nothing (owner, 30 December; replaces "colour only, no list") |
| Only ground with every kind of evidence | A tick that hides the rest; off at first (owner, 29 December) |
| Ground without section lines | Cut into squares of about a mile for ranking only; "square 4", never "section 4" (owner, 30 December) |
| Township figures | Geochemistry of a township, 0 to 100: a layer, never evidence. Tested weak, weakest for gold |
| What never ranks | Rock units, faults, geophysics, technical reports, state survey layers, township figures, prices. Tests guard the geology and the survey layers. Laboratory analyses do count, as samples do |
| Mineral records | A mine counts once, however many lists have it. Shown and not counted: Idaho's own black sand list, fluorine in phosphate rock, traces, samples of ordinary ground. Idaho's placers in MRDS keep counting (owner, 26 December). Thorium does not count as rare earth unless its name is added on the Commodities page |
| Lode and placer | Drawn, counted and named apart, and only where the source says which (owner, 26 December) |

**Map, candidates and the other pages**

| Topic | Decision |
| --- | --- |
| One view at a time | Ranked ground (opens first), Recent staking, Falling open; then under More views Open ground and lands, Geology, Closed claims by company, Mine waste (owner, 2 January), and Active claims and land managers, which has every layer for a mix of one's own (owner, 27 to 29 December). Ask before adding a view |
| A click | Takes the quarter section from zoom 11, with a button to the whole section (owner, 29 December). Not 40 acres: most claims are drawn by the quarter section |
| Green answer | Only where a full claim fits on free ground of what was clicked, and no doubt hangs on it; otherwise amber. The headline says the same in words (`verdict` in `public/answer.js`): "likely open", "may not be open", "partly claimed", "nothing likely open". The evidence stands on the line below |
| 40-acre cells where BLM has none | The app makes approximate ones, labelled approximate (`src/cells.js`) |
| Size of a forest withdrawal case | The smaller of its outline and BLM's recorded acreage, ignoring acreages under 10. The six small sites this affects stay closed (owner, 24 December) |
| Candidate | 40-acre cells saved for one commodity; never over an active claim or closed ground, checked again by the server. A cell is closed from half of it on. Its evidence is that of its best section, never added up. Distance to new claims stands beside it, never mixed |
| Legal description and county | In every file of a candidate, as BLM writes them (owner, 2 January 2027). Ground the app divided itself is called approximate; a piece without a quarter is told by its acres only. A county line within 200 m is named. An aid to look up the plat and the county records, never a location notice |
| Later conflict | After each sync a new claim or closure marks the candidate and raises an alert; the app never changes an outline (owner, 25 December) |
| Candidate statuses | Candidate, Reviewing, then Project or Rejected; changed by hand, with comments |
| Activity page | In place of alerts (owner, 31 December). One row per staking: claims of one holder within 50 m of each other, entered within a week of the first. Those of no tracked company show from 5 claims until asked for all. Filed by itself after 90 days, never by hand and never deleted (owner, 2 January 2027; the column `filed` of `app.activity` is no longer read). Only an alert about a candidate is filed by hand. In the app only, no messages sent |
| Commodity of a staking | Stated by BLM's Notice or Plan, or "nearby" from at least two kinds of evidence on open ground within 1 km. BLM never says what a claim is staked for |
| How minerals are held | Staked, leased, sold, or depends on the kind (`app.mineral`). Leased and sold ones have no ranking and no outline, and say why |
| Prices | Yearly from the USGS, monthly from the World Bank (CC BY). They rank nothing. Releases are never mixed, a changed layout is refused |

## 6. Pages

| Page | What it shows and does |
| --- | --- |
| Explorer | The map, and the start page. Pick a view and a commodity; click for the report; search for a place, mine, company or claim; outline and save a candidate. `More settings` holds the rest, and "Back to usual settings" names what is not as usual and undoes it |
| Activity | Stakings, closed claims, Notices and Plans by BLM's date, in rows that unfold, the newest first, under the five largest stakings of the period (owner, 2 January 2027). "New" counts from the last visit. Name a holder after looking a claim up at BLM; export. Alerts about candidates stand on top. Holder, state, commodity and smallest staking stand under More filters, whose line names what is set |
| Candidates | Saved outlines as a board or table, with evidence, open acres, room, nearest new claim and warnings; status, comments, export. Left as it is until two or three are saved |
| Companies | Stakers ranked over 90 days and 12 months; a page per staker with its stakings; tag names to a parent company; correct a company; names given by hand |
| Commodities | Prices and how they moved, and how many sections lie near new claims, as the map opens with them (`nearGround` in `src/ranked.js`); the minerals not followed under one line that names the largest rise and fall. The minerals followed, added or removed, and the names in the records that count. Removing one hides it and keeps its candidates |
| Rules | What every land layer counts as, and why; what counts as evidence. A change is previewed, applied and can be undone. Nothing has to be set, and the page says so first: the app reads each layer by itself, cautious where unsure |
| Data health | Whether the owner has anything to do. "For you to do", "To know" and the folded routine notes are sorted by `attentionOf` in `public/page-words.js`: claims or closed land that could not be read, and warnings about them that are not known to leave the ground closed (`KEEPS_CLOSED` in `src/health.js`), are always the first. Whether the data is fresh, the checks against BLM's own counts, the backup, every source. Run sync reads what is due or failed; the small second choice reads everything |

The views of the Explorer:

| View | Shows |
| --- | --- |
| Ranked ground | Likely open ground coloured by evidence or by closeness, with the best blocks in view |
| Recent staking | Active claims by age, red the newest (the owner's choice), with who staked and Notices and Plans. Or by year located |
| Falling open | Claims BLM closed lately, or with a payment overdue |
| Open ground and lands | Solid: likely open, by manager. Pale: everything else. Closed areas by name |
| Geology | Rock units, faults, samples as dots, geophysics pictures, state survey layers |
| Closed claims by company | Who held ground before, back to 1976 |
| Mine waste | Tailings, dumps, leach piles and slag on likely open ground; a tick adds the rest. Shown only: no ranking reads it |
| Active claims and land managers | Every layer |

**Rules for every page**

- One line per item, its detail a click away; the number always in sight; what repeats said once. **Warnings are never folded.** Before a page is changed, list what it shows, and look for each item afterwards.
- A report has one order: the answer, the facts, what to beware of, what the view or click is about, the rest folded. Each fact (Claims, Land, Minerals, Records) is one line that opens to its own tables; rocks, earlier holders, reports and the like stand under "More", whose line says what there is. The two outline buttons stay in sight at the foot. What was unfolded in a report stays so until the browser tab is closed.
- Ranked ground shows the view, the commodity, one line with the ranking, the distance and the period (`settingsText` in `public/answer.js`; a click unfolds the three), the colours, the warnings and the first 8 best blocks (owner, 2 January 2027; it changed the choice of 28 December to keep main settings in sight, for this view only).
- Dark stripes mean likely open and nothing else, broken where partly claimed; white lines, evidence on ground not open. Red ground is closed, except in Recent staking. All shared colours stand in `public/colours.js`.
- What lets ground look open by mistake is said in red below the colours of every view (`drawGaps` in `public/explorer.js`): claims and withdrawals without a place, claims or closures over 9 days old (`src/land-age.js`), fluorite and tungsten on land closed except to metals. A part of the map that could not be read is named over the map, with Try again (`public/tile-trouble.js`).
- No zoom numbers in notes: "Zoom in to see them" (`data-from`, or `closer` in `public/explorer.js`).
- One name for doubtful ground, "May not be open". "Conditional" is only the setting on the Rules page.
- A link sets the map for that visit only; the owner's own settings are kept. Filters that narrow Recent staking or Activity are not remembered, so nothing stays hidden unseen; on Activity they come back on the way back from another page, the same day. Periods, order and number of rows are remembered.
- Ranked ground and Recent staking each have a period of their own (`days` and `step` in `public/explorer.js`); a report goes by that of its view.
- A layer a view cannot draw is not listed there. Ticks are kept per view.

## 7. Architecture

A local web application, all open source, on one PC.

| Part | Tool | Job |
| --- | --- | --- |
| Database | PostgreSQL 16 with PostGIS (Docker) | Every source, dated history, rankings, candidates, companies |
| Sync | Node.js scripts | Page through each remote service, load, compare with the last sync, work out owners, open ground and rankings |
| Server | Node.js with Express | Pages, data API, vector tiles straight from PostGIS (`ST_AsMVT`) |
| Front end | MapLibre GL JS | Map and pages (Leaflet struggled at this volume) |
| Base maps | OpenStreetMap raster tiles | Background; the only thing the map fetches from outside |

The central design rule: **never query a government server at map time.**
Everything is copied into the local database first.

The server listens on 127.0.0.1 only, refuses other host names, and takes changes only from its own pages.

**To know before changing code**

- *Land.* Whatever writes `land.surface`, `land.designation` or `land.withdrawal` does it inside `underRules` (`src/land-rules.js`). These tables are emptied with `DELETE`, not `TRUNCATE`, so the map goes on reading. Surface and designations are stored in pieces: draw them without outlines.
- *Ranking.* A query that reads it by section joins `app.ranked_section`, never `land.section`, or the squares are silently left out. What counts is read from stored bits (`app.section_evidence`), so a change of the evidence settings ranks again without a new search. Ranked ground is counted in one place, `rankedGround` in `src/ranked.js`.
- *Overlays* snap to a grid of 1e-9 degrees: without it PostGIS 3.4 silently lost whole shapes.
- *Tiles.* When what a tile holds changes, raise `MAKE` in `src/tiles.js`, or browsers keep the old ones.
- *A new layer* goes into `GROUPS` (explorer.js), a tick box (explorer.html) and `OFFERS` (`public/views.js`). *A new setting* goes into `USUAL` and `SETTINGS` there and into `changes` or `foldedChanges` (explorer.js), or "Back to usual settings" will not know it.
- *A new warning* in the report goes into `lines` of `drawReport`, where it is always in sight.
- *Data health.* `ROUTINE` in `src/health.js` lists the sentences known as routine; any other warning stays in view, on purpose. `readFigures` in `src/sync/checks.js` reads the words of the check's own report: change them together.
- *Kept answers.* What takes long and changes only with a sync or an edit is read through `keep` in `src/kept.js`. Its key must name all the answer depends on. It goes by `src/data-version.js`, the settings and the companies: an edit that changes an answer must call `markChanged`, in its own transaction.
- *Time limits.* Routes that only read ask over `readDb`, where a query ends after a minute; tiles over `tileDb`; edits over `db`, without a limit.
- *Errors.* `explain` in `src/db.js` words the known ones (503). Any other is answered with 500 and written to `data/app.log`, without what was sent.
- *Edits* run in one transaction, take the sync lock, and are refused while a sync runs.
- *A source that fails* keeps its stored rows; a sync that finds over 10% fewer rows, an unreadable answer or a missing state stops and changes nothing. One that says "the source has N records, more than 10% fewer than the M of the last sync" can be taken over once on Data health (`POST /api/sync/accept`, `acceptFewer` in `src/sync/stage.js`), never with fewer than were shown; the claims, the names, the samples and sources that lost shapes cannot. A claim counts as closed only after BLM was asked for it by number.
- *Test a loader against what it asked for:* tests fail when it reads a field it did not request.
- *GDAL* runs in Docker, for the geophysics pictures only (`npm run geophysics`, once per PC). Nothing is installed in Windows.
- *Background.* Windows runs the sync and the backup; both wait 15 minutes for Docker.

## 8. Phases

Phases 0 to 5 are built: foundations; land and claims; claim monitoring; prospectivity, since replaced by Ranked ground;
candidates; more evidence. The plan and build order of each are in docs/history.md, "Section 8, Phases". The acceptance
checks still guard the app; run them after a change of land, claims or evidence:

- After every sync the app compares its claims with BLM's own counts, and the 20 largest stakers with a second tally (step `checks`).
- `npm run check:sections`: availability of 20 sections worked out a second way. All agreed in December; the owner confirmed the list.
- `npm run check:districts`: 24 of 25 known districts have two or three kinds of evidence. The 25th is a rough point in the list. Never tune the app to make one pass.

## 9. What was wrong with the v0.2 prototype

Do not reuse its data access code.

- The watchlist queried fields `STATE`, `DISPOSITION`, `CSE_NO`, which do not exist on BLM's service (the real ones are `GEO_STATE`, `CSE_DISP`, `CSE_NR`), and read at most 2,000 rows per state. It likely never returned real data, and claimant was always saved empty.
- Openness was hard-coded to full; no land status was checked.
- The MRDS ArcGIS service it used has only commodity codes, with no `commod1` to `commod3`, state or coordinates.
- SQL `where` strings were built by concatenating user input.
- Its critical-minerals list was a hard-coded 30; the 2025 list has 60.

## 10. Data sources and audit findings

Every source with its address, terms and last sync is in `meta.source`. The dated findings and build reports that stood
here are in [docs/history.md](docs/history.md), under the same headings; the index is below.

### Rules for every remote service

- **Read only.** Never call an edit operation. At least one CLAIMS service allows anonymous edits; that is a reason for sanity checks, not a facility to use.
- **Do not scrape `reports.blm.gov`.** It answers a program, but its robots file bars programs from `/report/`, where the reports are (read 1 January 2027); `mlrs.blm.gov` bars its case pages too. It is the manual fallback only. Each claim the app lists links to its page there (`public/blm.js`); the page opens in the geologist's own browser and first shows a notice of monitoring to accept. The app itself never reads it.
- ArcGIS services cap each request at 2,000 rows. Page with `resultOffset` and `resultRecordCount`, ordered by object id.
- Resolve CLAIMS layers **by name**, not by id: ids differ per state (1, 4, 7, 10, 13, 16, 19, 22, 25).
- Keep a dated copy of everything; stop a sync when a source loses more than 10% of its rows (`meta.setting`).

### Terms and people

- **Private people stay private.** Where BLM and the listings mask a person, no other source may bring the name back. Oregon's old assays name people and addresses: those fields are never asked for, the scans are not linked, and `src/sync/oregon-text.js` drops phrases that could name somebody.
- The Arizona survey says "All rights reserved": its data stays in this database, never in the repository, and is not passed on. Other sources without a licence are noted in `meta.source` as used inside the app only.
- Prices of the Central Bank of Chile need the owner's token in `.env`; the bank wants it in the address, so no address or network error may reach a message. The bank must be named as the source.
- The patents of AZ, CA and ID come from a third party's copy ("as is", BLM to be cited). If it disappears the stored rows stay.

### Traps in the main sources

- Claims: the state comes from `geo_state`, never from the serial number (Washington claims carry OR, South Dakota ones MT). BLM's own `LOC_DT` is empty. Notices and Plans double the serial prefix.
- **No claimant for the other states exists in any open service** (searched 1 January 2027, every address in `docs/Services.docx` too). Ways left: a report a person exports, or asking BLM for an extract.
- Listings: several rows per claim, so count by serial number; a co-held claim has several holders; the listing lags BLM by weeks, and new claims stay nameless that long.
- Ranges over 100 and half ranges are written in two ways; the order of reading in `src/sync/claims-on-grid.js` was measured on claims with a shape. Do not change it by guess.
- `blm_created` is the day BLM entered a claim, stamped at midnight UTC: cut periods on whole dates, never on `now()`. It means nothing before 2021, and comes a median 75 to 85 days after the location date.
- Thousands of listed claims are in neither of BLM's claim layers. Never show them as closed on the listing's word; counts of a staker's claims join to `claims.claim`.
- Status Records, pending cases and revoked ones lie in the same withdrawals layer as those in force.
- Bears Ears comes from BLM's layer, not PAD-US, which has the outline before the reduction of 13 July 2026.
- BLM's classes of wild rivers are not always right: where the Forest Service draws the same river, its class decides.
- Much gold and silver in the samples was measured by methods that see only rich ones: a blank there has no place among the others.
- `mrdata.usgs.gov`, `apps.fs.usda.gov` and `data.fs.usda.gov` do not answer this PC. Nothing depends on them.

### Index of docs/history.md

Search the file for a heading; most carry their date there.

| Topic | Headings there |
| --- | --- |
| Claims: layers, first load, placing them on the grid | BLM claims; First claims load; Claims placed on the grid; Re-checked from the owner's PC; Not verified |
| Who holds the claims | Claimant names (Nevada Division of Minerals); Claimant names from BLM's own offices; Claimant names; Naming claims by hand; Inferred owners |
| Land, grid and withdrawals | Land status; Replacements for the unreachable servers; Withdrawals layer; Land layers; Open items worked through |
| Land rules and the law | Forest Service rules answered; Rules checked against the law; Doubtful ground stays open; National Forest areas closed by law; Strips along wild rivers; Las Vegas Valley and acquired land; Rules page; Closed land the app still misses; What the app says about ground |
| Mineral ownership | Federal minerals in Nevada, Arizona, California and Idaho |
| Records, samples and other evidence | MRDS; Critical minerals; Phase 5: survey; Phase 5: more evidence; Four more mine lists; Six sources beside the scores; Arizona survey; Geochemistry: samples as dots |
| Claim monitoring, Companies, Activity | Phase 2, claim monitoring: survey and foundations; Companies page; Companies corrected; Alerts; Alerts that help to choose, and closeness on the cards; Activity page; The Activity page; Notices and Plans of Operations; Acceptance checks of Phase 2; The app keeps itself fresh |
| Rankings | Phase 3, prospectivity; The owner's vision for the map and commodities; Ranked ground; Evidence near new staking, and the whole block; Only the strongest evidence; The best blocks in view; Pieces without section lines are ranked by squares |
| Views of the Explorer | Explorer; Recent staking; Recent staking in steps; Open ground and lands; Geophysics overlays; Geology: rock units and faults; More detailed geologic maps; Falling open page and closed-claims sync; Activity and Falling open join the Explorer; Closed claims by company; Mine waste |
| The panel, the report and words on screen | A shorter Explorer; A simpler panel; One meaning for each colour and stripe; The report, the menu and the other pages; Layers that belong to the view; A click takes the quarter section; Safer answers; Search; Wording, colours and folding; Back to usual settings; The signs cleared up; Simpler pages without losing information; Five steps after the second evaluation; Third evaluation; Claims the map does not show; Periods, filters and decisions; Fourth evaluation |
| Candidates | Phase 4: survey; Phase 4: candidates; Legal descriptions and counties; From a report to a candidate; The whole block from the report |
| HANDOFF.md before it was shortened | Section 2, Where things stand; Section 3, Database: running; Section 4, How the owner wants to work; Section 5, Decisions; Section 6, Pages; Section 7, Architecture; Section 8, Phases; Section 11, Open items; Section 12, Risks to keep in view |

## 11. Open items

Finished items are in docs/history.md, "Section 11, Open items".

### For the geologist

None of these blocks the work.

1. **Lincoln and White Pine counties, Nevada.** Two laws withdraw BLM land there that the app shows open. The Rules page loads it with one button. Closed takes away 69,831 acres of likely open ground; Conditional keeps it with a warning.
2. Save two or three real candidates, and open one exported Shapefile, KML and GeoJSON in the program you use. Samples are in `data/export-samples`.
3. Withdrawal types the app reads by itself and nobody has checked (116 of 127 types, all 16 segregation wordings; "Not checked yet" on the Rules page). They were compared with law and orders, not with the Master Title Plats. The laws of named areas and rivers (`land.area_law`, `land.river_law`) were read by two readers, not by you. Change one only where you disagree: a wrong Closed hides open ground.
4. Possible openings worth a look at the Master Title Plat: Ruby Mountains NVNV106695370 is the best proven; the others are under "Rules checked against the law".
5. How the mineral ownership codes were read: [docs/mineral-code-review.md](docs/mineral-code-review.md), first the national grasslands (question 10). A landman should confirm the patent rules ("Federal minerals in Nevada, Arizona, California and Idaho").
6. How each mineral is held, and whether 17 plain nonmetals should go on counting as metals with a warning (`app.mineral`).
7. Two defaults: Wyoming's trace code `T` (6 records, not counted) and rare earths in phosphate rock (30 records, counted).
8. After a few weeks of the Activity page: is the first view, 30 days and stakings from 5 claims, right?
9. One sample export of BLM's Serial Number Index report. An import could then be designed; it may also place the claims that have no location.
10. The 96 claims on undivided blocks are not placed: show them, marked as a block?
11. Only if uranium or vanadium is added: is 500 ppm uranium the right floor for an analysis in Wyoming's list, and should vanadium as a by-product stay uncounted?

### For the build

1. **Check of the copy: explained, harmless.** The copy of 31 December was made before BLM had published all of 30 December; no finished day differs. The check should compare finished days only (`windowsBefore` in `src/sync/checks.js`).
2. **Wyoming's mine list** has been offline since 26 December; 55 older records stay and the app tries daily. When it is back, compare two lists before trusting the sync: the survey now calls the one step `mines-wy` reads "MinesOld", and its map uses `https://portal.wsgs.wyo.gov/ags/rest/services/Minerals/Mines/MapServer/0`. If that is the better list, change the address in `meta.source` by a migration and the fields in `src/sync/mines.js`. About 2,800 records are expected, nearly half sand and gravel.
3. **After 15 January 2027** look at Amargosa, NVNV106391927, whose withdrawal ends then.
4. The sync that Windows starts has not yet done a whole weekly round without help: see that the one of about 7 January does.
5. Closed land the app still misses ("Closed land the app still misses", "Strips along wild rivers"): Carson City, about 15,600 acres; rivers under study, 16 U.S.C. 1280(b); part of the Wyoming oil shale land; sales, exchanges and classifications, a BLM layer the app does not read.
6. The 76 untracked stakers with 100 or more new claims in 12 months were looked up on 2 January 2027: [docs/untracked-stakers-2027-01-02.csv](docs/untracked-stakers-2027-01-02.csv), 42 with a company behind them. Loaded the same day on the owner's word, as provisional companies; the rows are in `docs/claimant-company-review.csv` too. The 34 others stay untracked.
7. AZGS mine files (AzMILS) at mininginfo.azgs.arizona.edu answered 503 on 26 December. They mostly repeat MRDS; try again some day.
8. The USGS file of heavy mineral concentrates answers no program. It could be downloaded by hand and loaded; only 434 samples are held.
9. Should a token for the Central Bank of Chile ever be set, check its first sync against the bank's own page: it was tested with made-up answers only.
10. Known and left: two claims whose texts name townships over 100 km apart (CA106788658, NV106861013; the description wins); a State setting follows a mapped piece across a state line; the cobalt zone at Clear Creek, Idaho, is drawn closed.

## 12. Risks to keep in view

| Risk | Mitigation |
| --- | --- |
| The claimant services are run by one state agency with no published schedule or terms | Local history; manual import of the BLM report as fallback |
| Claimant data lags BLM by weeks | Inferred owner, labelled; naming by hand |
| BLM shows a new claim two to three months after it is staked, and draws about 4,000 active claims away from a section their text names | The report, the candidates and their files say so: check the county records |
| Claim footprints are quarter sections | "Partly claimed" and its warning, clear labelling, field verification outside the app |
| MRDS is old and uneven, thin for rare earths and fluorite | USMIN, state records and geochemistry, added in Phase 5; still thin for gold, silver and copper after 2011. Unexplored ground stays blank |
| The app says "likely open", never "confirmed open" | Keep that wording everywhere in the interface |
| Withdrawals without an outline (104) and active claims without a place (about 6,900 in the 11 states, most in Wyoming) are on no map, so their ground can look open | Counted below the colours of every view, named in the report where known, by state on Data health |
| Database and backups both stand at one place, on C: and a USB disk | The owner knows; a copy elsewhere was declined for now |
| The sync and the backup need Docker, which does not start with Windows | The app's start opens Docker; both tasks wait 15 minutes for it |
