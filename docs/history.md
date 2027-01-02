# History of the build

This is history: dated reports of what was built, measured and found, moved here unchanged from HANDOFF.md on 1 January 2027.
Read a part when a topic needs it, not the whole. **Where it differs from [HANDOFF.md](../HANDOFF.md), HANDOFF.md wins**: many
settings, names and pages below were changed or removed later. The headings are listed by topic in section 10 of HANDOFF.md.
Links in the old text count from the project folder, not from `docs/`. "Section 10" in it means the build reports of this file;
other section numbers mean HANDOFF.md. New build reports go at the end of the first part.

## Build reports and source findings

The 27 sources audited, with addresses, are in `meta.source`
(`db/migrations/002_reference_data.sql`). Audited 24 December 2026, read-only.
Later migrations added `blm_states`, `blm_wsa` and `claims_inferred` and retired
three Forest Service sources, so the table holds 30 rows, 27 of them active.
Six active sources have no sync yet: closed claims, Notices, Plans of
Operations, the historic claimant layer, the manual Serial Number Index report
and MRDS.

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

No national BLM map service carries claimant names; two state offices do (next
heading). The rest come from claim-listing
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

### Claimant names from BLM's own offices (added 1 January 2027)

| Step | Source | Gives | Limits |
| --- | --- | --- | --- |
| `blm-names-ak` | BLM Alaska, `BLM_AK_Federal_Mining_Claims`, layer 0: 10,181 active claims | Claimant, location date of most | New claims 4 to 6 weeks late |
| `blm-names-nm` | BLM New Mexico, `BLM_NM_Mining_Claims___Poly`: 15,254 claims | Claimant | Cut at 50 characters, no dates; newest claims of about 8 December 2026 |

- They only fill active claims that no listing names, so a listing always wins and no claim gets two spellings of one holder. First load: 10,174 claims in Alaska, 175 in New Mexico.
- **Both name people, whom BLM's reports and the listings mask.** A name is kept when it holds a word only an organisation has, or when a listing or the records of March 2025 show it; any other becomes Private Individuals (1,273 and 61 claims). The word list is `ORGANISATION` in `src/sync/claimants.js`.
- Alaska is outside the 11 states: its claims count on the Companies page and in the search, and are not on the map, in Activity or in any ranking of ground. Companies marks a staker with most of its claims out there "outside the map".
- Not stored, as nothing uses them: disposition date (Alaska) and lead file (New Mexico).

**Searched and not found, 1 January 2027: a claimant for the other states.** Every layer of `nlsdbpubgis.blm.gov` (both directories), `natl`, `natlprograms` and `natlplss` was read, which covers all BLM addresses in `docs/Services.docx`. Notices, plans, rights-of-way, coal and other cases have a customer field (`CUST_NM_SEC`); the mining claim layers do not, and their `LOC_DT` is empty on all 4.4 million records. Other BLM state offices, state surveys, ArcGIS Online and county recorders gave nothing fresher than the listings. Not ruled out: BLM Arizona's `minerals` folder, which needs a token. Ways left: importing a report a person exported, or asking blm_mlrs@blm.gov for a regular extract.

**Where CLAIMS gets its names** (read 1 January 2027 on its own map page): the claims are queried from BLM's public report "PUB MC Serial Number Index" and joined to the sections. It names no service; how the report is downloaded is not said. Anyone can run that report and export it; its columns are those the listing syncs read.

### Naming claims by hand (added 1 January 2027)

The owner looks one claim of a staking up at BLM and names its holder in the row on the Activity page (Holder: Not known yet, or Inferred, to check). Code: `src/namings.js`, `public/naming.js`, migration 074.

- **The claim looked up is confirmed, the rest of its staking is inferred from it.** Tested on 123,000 claims with a listed holder: one claim spoke rightly for its batch (same name stem, within 25 km, entered at most 14 days apart) in 99.7% of cases. Other rows of the batch are offered with it.
- **A prefix met later is only a suggestion**, never a name: an earlier claim's prefix gave the right holder 80% of the time within 25 km and 60% in the state. The holders listed within 10 km are shown as clues.
- **A listing always takes over.** Holders are kept with basis `inferred`, method `confirmed` or `batch`; the step `inferred-owners` gives them again at each sync. Where a listing disagrees, the row says "not as you named it" (Holder: Listed otherwise).
- **Nothing is overwritten:** a name given before is undone first, in its row or under Names you gave on Companies. Undoing returns to what the app had inferred.
- A save works out the closeness again, as a tag on a company does: about 35 seconds for the largest batch (593 claims). It is refused while a sync runs.
- **Left out:** claims older than the Activity page (about 20,000 without a holder) and those outside the 11 states.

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
- Each of `commod1`, `commod2`, `commod3` is a comma-plus-space separated list (`Gold, Lead, Copper, Silver`). Split into whole tokens; substring search gives false matches. Not needed since the service replaced the bulk file: `geo.mrds_commodity` has one row per commodity.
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
are has not been checked. The Forest Service publishes 451 wilderness areas on
ArcGIS Online (a dated snapshot):
`https://services1.arcgis.com/gGHDlz6USftL5Pau/arcgis/rest/services/RoadlessDEIS_WildernessAreas_20260123/FeatureServer/0`

That snapshot is more than a cross-check. Migration 005 made it the source
`usfs_wilderness` again, step `usfs-wilderness` loads it, and its areas are
stored in `land.designation` as wilderness that closes land. It has no state
filter, so it also holds areas outside the 11 states.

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

### Withdrawals layer, 24 December 2026

- `CSE_DISP`: Status Record 41,325; Authorized 6,908; Interim 910; Pending 483. In the 11 states (or with no state): 46,984 cases, 827 without a shape.
- **105 cases that close land had no shape** (111 since 26 December 2026, after stricter rules; the largest of all is now drawn, section 10, "Rules checked against the law"). No map or overlap test can see them, so their ground looks open, as with claims without a shape. The Data health page still says 100: it shows the message of the last withdrawals sync, and migrations 008 and 010 changed the rules after it.
- **Status Records carry no name, date, acreage or segregation**, only a type and land description. BLM says its old Status module held mainly pre-1984 withdrawals. Whether they are still in force is not established. The geologist decided on 24 December 2026 that they do not close land (section 5).
- For authorized cases `SEG_MIN` is mostly filled (885 of 6,908 empty), so the case's own field can decide and the rule for its type covers the rest.
- `CLSD-EXCP METALIFRUS MNG` (648 authorized, mostly public water reserves) means closed except to metals (section 5).
- Power site withdrawals were opened to mining claims by the Mining Claims Rights Restoration Act of 1955 (43 CFR 3730), unless another withdrawal applies.

### Land layers, 24 December 2026

- **Check against BLM**: on 20 sample sections across the 11 states, all 160 comparisons (surface manager, withdrawals, wilderness, study areas, monuments, ACECs, forest wilderness, claims) matched BLM's live services. This proves the copy, not the withdrawal rules.
- **New claims show whether ground is really closed.** Open claims BLM recorded since 2024 whose centre lies inside, per 1,000 square kilometres: wilderness 1.4, monuments 3.1, conservation areas 3.9, study areas 10, **ACECs 81**. The monument and conservation figures were 1.5 and 0.7 before several units were given their right kind by name; recomputed on 25 December 2026.
- Status Records outline over 8 million square kilometres in total, more than twice the area of the 11 states.
- Of the BLM and Forest Service land the drafts leave open, about 23% lies under a Status Record of a type that would otherwise close it (sample of 3,295 sections).
- Two surface areas, Wyoming private land among them, are too large for BLM's server to send in full. They are read simplified by about 1 metre.
- Surface polygons are repaired part by part. Repairing a statewide area whole took minutes.
- Land syncs stop, changing nothing, when the source lists fewer records than it counts, when a record loses its shape, or when a covered state is missing.
- `land.surface` and the grid were emptied with `TRUNCATE` inside the saving transaction, which made readers wait. Since 25 December 2026 they are emptied with `DELETE`, so the map goes on reading the old rows until the new ones are saved, and the tables are vacuumed afterwards. A test holds a reader open across both syncs.
- The surface sync selects areas by BLM office (`ADMIN_ST`), not by geometry as the audit advised, because Oregon's office covers Washington. The 602 areas are stored as 377,174 pieces, and `land.surface` is not cut at the state lines.
- The land tables keep no dated history: each sync replaces `land.surface`, `land.designation`, `land.township` and `land.section`. Claims, holders, listed sections and withdrawals do keep it.

### Claimant names, 24 December 2026

- 1,370,319 listing rows from ten services, the same totals in both databases.
- 94.8% of the 585,124 open claims in the 11 states have a listed holder, counting masked ones.
- `claims.claim_section` holds the listed section of every listed claim and a point for all but 3,356 of them. Of the 14,443 open claims without a shape, 8,710 have a listed section and 5,956 of those a point.
- The point is the centre of a quarter section, or of the section: never finer.
- Only 4,897 of those 5,956 points fall inside a loaded section. The listed township, range and section text finds a loaded section for 6,877 of the 14,443, and text or point together for 7,033, but only when ranges of 100 and over are read correctly: the listings and BLM's land description write range 109 West as `0109W`, the grid as `1090W`. Without that, Wyoming mostly fails to match.
- A claim can have several holders. The owner decided: a co-held claim counts once, at the highest tier, and a named holder beside a masked one is shown with "and Private Individuals".

### Inferred owners, 24 December 2026

- An owner is inferred when at least two claims with the same name stem in the same township have a listed owner and 90% of them agree. Both limits are settings. Basis is `inferred`, never mixed with listed holders.
- 42,079 open claims have no listed holder: 7,236 got an inferred owner (487 of them the masked claimant), 34,843 stay unknown. In the 11 states: 554,525 listed, 7,068 inferred, 23,531 unknown.
- The parallel session tested the rule on claims with a known owner: 99.8% correct at 90% agreement. The comment in `src/sync/inferred-owners.js` says 98% for the same method; the two figures have not been reconciled.
- A second method, by adjoining claims, is built but off: it was right 79% of the time.
- Loading the listings again corrected the quarters on 1,679 section rows and five normalised names. No holder changed.

### Claims placed on the grid, 25 December 2026

- Step `claims-on-grid` runs last and takes about 40 seconds. It rebuilds `claims.claim_placement` and `claims.township_claims` on every run.
- **One source per claim**, the first of these that finds a section: (1) BLM's land description read as written, (2) the claim listing (`claims.claim_section`) read as written, (3) the description read as plain numbers, (4) the listing read as plain numbers, (5) the section under the listing's point. `basis` records the source and `reading` how the numbers were read (`as_written`, `plain_number`, empty for a point). Loaded: description as written 1,875 claims; listing as written 3,198; description plain 1,603; listing plain 715; point 142.
- **Township and range are written two ways.** The grid's form is three digits and a fraction digit: `0140W` is range 14 West, `0472E` range 47 1/2 East (half ranges are real, in Nevada). Some texts give plain numbers: `0101W` is range 101 West in Wyoming, `0034N` township 34 North in California. Of the 2,318 claims placed by a plain reading, 2,185 are in Wyoming.
- **The township is decided before the section.** A plain reading is tried only when the township as written does not exist in the claim's state (Washington counts for Oregon's office, and the state of the serial number counts too), and only when exactly one plain reading does. The first rule took a plain reading whenever the township as written lacked that section number, which put some 29 claims a median 170 km from the township their text names.
- **The rule was measured, not assumed.** On 25 December 2026 it was replayed on the 590,282 open claims that have a shape, asking whether the section found touches the shape. Another chat did this first; four independent checks then repeated it. Results: where the two sources name different sections, sections only the description names touch the shape for 1,994 of 2,103, sections only the listing names for 603 of 988 (both name the same sections for 536,991 of 554,341 claims). A plain reading taken although the township as written exists was right for 3 of 4,945 listing rows. Where the township as written does not exist and two plain readings do, the lower-ranked one was right for 4 of 32 rows, so neither is taken. A plain reading under the present rule touches the shape for 172 of 223 description parts, and the worst miss is 27 km.
- **The listing's point comes last and is the least sure.** It places a claim only when no text does. Where the text finds nothing, the section under the point touches the shape for 7,733 of 9,348 rows (California 3,769 of 3,813, but Montana 570 of 1,032 and Idaho 747 of 1,202); all but 16 of the misses lie within 5 km. The Explorer says so on each such claim. Most land on protracted blocks numbered 37 and up in the township the text names (Montana, 81 claims). A point cannot check a reading: for ranges of 100 and over the points lie in Nebraska, about 840 km from their Wyoming claims, because the listing service read `0100W` as range 10.
- A placement covers the quarters named (NE, NW, SW, SE), cut from the section by halving its extent, or the whole section when no quarter is named. Measured on 131,596 claim and section pairs with a shape: 5.9% have more than 5% of the claim's ground in that section outside the named quarters, and 2.3% more than 25% (worst in Oregon, Montana, Washington and Idaho). **Availability (Phase 3) should therefore count the whole section of a placed claim as claimed**, not only its quarters; the map may keep drawing the quarters.
- **Half townships and ranges** (28 December 2026, migration 059): the grid writes range 37 1/2 East `0372E`, some texts `0375E`. No township of the grid ends in 5, so this reading (`half_decimal`) comes last, before the point, and never replaces one as written. It places 96 claims, 94 in Nevada and 2 in Colorado; 95 had no place before, 68 of those entered in the last 12 months. Of 23 texts of claims with a shape 21 touch the section found; the other two lie on its edge, because BLM drew only the part outside the half range.
- **Quarter-quarters**: where the text names them (`SWNE`), a claim without a shape is drawn on those 40 acres, not on the quarter: 233 claims, `claim_placement.quarter_quarters`. Tested on 251 claims whose own shape is one quarter-quarter: 240 agree. Only the drawing is finer. Availability and partly claimed ground still count the section, because a full lode claim (1,500 by 600 feet) can reach into the next quarter-quarter.
- **Claims without any location text stay off the map** (owner asked, 28 December 2026): BLM's service was read again and has neither shape nor text for them, so any cell would be a guess. They appear when BLM adds a location.
- A text whose section number is over 99 (`923`) is not placed. A section named once can match two cells of the grid that share its number (a surveyed and an unsurveyed part): 16 claims are drawn on both. 648 placements (535 claims) sit on protracted or unsurveyed cells.
- By state, placed of those without a shape: WY 3,722 of 8,550; MT 2,077 of 2,453; NV 586 of 1,066; CA 360 of 1,256; ID 238 of 300; AZ 196 of 239; CO 136 of 340; UT 88 of 90; OR 80 of 95; WA 40 of 41; NM 6 of 13; and 4 of the 90 counted under South Dakota.
- Not placed in the 11 states: 6,914. About 5,390 have no location text at all, 4,600 of them one Wyoming batch BLM created on 13 August 2026. About 985 name a township the grid does not hold, 676 of them in California: Death Valley (`27 0250N 0030E`), for one, has no sections in BLM's grid. 96 (CO 60, CA 36) name a township the grid holds only as one undivided block; they are left unplaced, since a block must never mark its whole area as claimed.

### Phase 2, claim monitoring: survey and foundations, 25 December 2026

Build order agreed with the owner: (1) foundations, built; (2) Companies page: stakers ranked, a profile per company, tagging claimants; (3) Activity page: new claims per township, time slider, filters; (4) closed-claims sync and Falling open page; (5) Notices and Plans of Operations on the Activity page, from BLM's two layers; (6) in-app alerts; (7) the two acceptance checks, after a second weekly sync. Left out for now: the 5.3 million row historic layer; a prospectivity ranking on Falling open (Phase 3); the Serial Number Index import, until the owner supplies one sample export (its format is recorded nowhere).

What a read-only survey by five readers and a critic found:

- **No history exists yet.** Every claim was first seen on 24 December 2026, none is closed and `claims.claim_event` is empty. The first week-on-week difference comes with the sync due 31 December. "A week's new claims match BLM's service" passes today (14 to 20 December: 1,948 locally, 1,948 at BLM) only as a check of the copy.
- **Two dates, months apart.** `blm_created` is the day BLM entered the claim: complete to last week, never empty, but meaningless before 2021 (358,393 claims carry 2021) and with batch days (13 August 2026: 4,916 claims). The location date is on `claims.claim_holder`, for 93% of open claims. BLM enters a claim a median 75 to 85 days after it is located, 95% within about 6 months. Windows must be cut on whole dates, never on `now()`: `Created` is stamped at midnight UTC.
- **New claims are nameless for weeks.** Of the 1,181 claims BLM entered in the last 7 days in the 11 states, none has a listed holder; 302 have an inferred one. The listings were last republished on 6 December 2026 and their schedule is not known.
- **BLM publishes no closing date and no reason.** Its closed layer (77,902 claims, a rolling 12 months, 37% without a shape, no state field, 28,209 in Alaska) has only `Modified`, which moves in batches (28,904 in June 2026). Closings between 18 March 2025 and 22 December 2025 are in no source read.
- **A closed claim's holder turns not current** once the listing drops it (`src/sync/claimants.js`), so Falling open and "last holder" must read holders that are not current.
- **Payment dates are informative:** 542,174 open claims are paid to 1 September 2027; 20,262 show a date already past (20,006 of them 1 September 2026), and the listing may simply be behind.
- **5,580 listed claims are in neither of BLM's layers** (2 of a sample of 40 were in the closed layer). Most were located in 2025 or 2026. They must not be shown as closed on the listing's word, and staker tallies must join to `claims.claim`.
- **Notices and Plans:** BLM's layers list only open cases (1,258 and 1,122), one row per case, with a doubled serial prefix (`WYWY106884855`) and an operator on 62% and 72%. The Nevada Division of Minerals republishes them per state, closed cases included (not in `meta.source`).
- The app has no data-changing route except starting a sync, no body parser, and the tile cache is cleared only by a new sync: the Companies page brings the first edits and needs a second signal for tiles coloured by tier.

Foundations built:

- `claims.company` gained `is_tracked`, `is_private`, `is_large` (said by hand; empty leaves it to the market capitalization), `kind`, `review_status` (`provisional` or `owner`), `identity_note` and `review_key`. `claims.claimant.company_basis` says who linked it: `review_file`, `owner` (also "no company") or `same_name`.
- The review file proposes one company per ticker, or per name without one: 195 companies, 346 claimant rows (261 names) linked, 48 private, 145 with a figure. Rows of one ticker that disagree give the newest dated figure. Three figures have no date (KGHM twice, ioneer).
- **Tier of a claimant:** Private Individuals if masked; large if its company is tracked and flagged large or over `large_company_usd`; tracked if its company is tracked; else untracked. **A claim** takes the highest tier among its current holders, and that holder leads; between equals the one holding more claims. Open claims today: large 220,954; tracked 119,786; untracked 184,466; Private Individuals 45,362; no holder known 34,843.
- A reload finds a company by the file's key, not its name, so a renamed or confirmed company stays the owner's, and a deleted one (its key in `claims.company_review_dropped`) does not come back.
- Derived steps now follow their inputs: `inferred-owners`, `claim-owners` and `claims-on-grid` are due whenever a step they are worked out from is due (`after` in `src/sync/steps.js`).
- For the owner to correct on the Companies page, found by the review: 44 private entries with no figure and a few that are not companies ("Undisclosed private buyer", "Private family company", Best Friends Animal Society) are tracked and lift some 45,000 claims to the tracked tier; private groups plainly over US$100 million (Waterton, Graymont, Electrum, Koch) are not flagged large; "Rio Tinto 55%" (Resolution Copper) is apart from Rio Tinto; San Rafael Resources carries another company's ticker; NEDEEL's proposed parent appears linked to NV Resources itself.

### Companies page, 25 December 2026

Step 2 of Phase 2, built, reviewed by three independent readers and checked in the browser.

- **A staker** is a parent company with the claimant names linked to it, or a claimant name linked to none. Private Individuals are one line outside the ranking. The ranking is by new claims (last 90 days or 12 months, by the day BLM entered them, whole days in UTC), by open claims or by market capitalization; it can show all stakers, tracked companies, companies to check (provisional) or untracked claimants not yet looked at. A claim held by two stakers counts for both; within one staker it counts once. The rank is a staker's place among all stakers, whatever filter is on.
- **A profile** (`/companies.html?company=12` or `?name=...`) shows the claimant names with their spellings and BLM customer numbers, open claims by state, open claims by year located (location date), and the 25 claims BLM entered most recently.
- **Edits:** add, save or delete a company; tag every spelling of a claimant name to a company; record that a name has no parent company. Saving a company makes it the owner's (`review_status = 'owner'`). Routes: `POST /api/companies`, `PUT` and `DELETE /api/companies/:id`, `PUT /api/claimants/company`. Each edit is one transaction on one connection, takes the sync lock (so it is refused while a sync runs, and two edits queue), and works out again the owner and tier of only the claims its claimants hold (`rebuildClaimOwners(db, { claimantIds })`, checked equal to a full rebuild).
- **The owner's word covers a name, not a row:** a spelling that arrives later takes the owner's ruling in the weekly step, a reload of the review file never relinks a name the owner ruled on, and deleting a company leaves the names the owner had tagged to it as "no parent company".
- The ranking reads every holder (about 1.5 seconds), so the server keeps it until the next sync or edit.
- Checked against the real data by a reviewer's own SQL: all 3,069 stakers, the totals, ten profiles and all 605,411 claim owners agree. Of the 18,752 claims BLM entered in the last 90 days, 4,657 have no holder known yet.
- Not done: no link from a claim on this page to the Explorer (the Explorer takes no address for a claim yet); tiers are not coloured on the Explorer map; market capitalization is typed one company at a time.

### Alerts, 25 December 2026 (replaced by the Activity page on 31 December 2026)

Step 6 of Phase 2, built, reviewed twice by independent readers and checked in the browser.

- **The step (`alerts`, a few seconds, last in the order)** reads only what the other steps stored and writes `app.alert`. One alert stands for a company, a township or a case, never for one claim. The Alerts page (`/alerts.html`) lists them by the day they were raised; the bar of every page shows how many are waiting; the owner dismisses one, or all those shown, and can bring a dismissed one back.
- **The four triggers:**
  - *Tracked company stakes:* open claims whose current holder (listed or inferred) belongs to a tracked company, not yet alerted on for that company. A new claim has no named holder for two to four weeks (of the claims BLM entered in the last 7 days none has a listed one), so the memory is per claim and company: the alert comes when the holder becomes known, for as long as BLM entered the claim within `alert_company_days` (120). The alert says how many of the holders are inferred. A name the owner links to a company later is not news: the holder must be new to the app.
  - *Staking burst:* `alert_burst_claims` (20) or more open claims entered by BLM in one township within `alert_burst_days` (14), when at least one is new to the runs. Counted over the days, not within one run, because BLM keys a block over several days. No second alert for a township within 14 days unless the new claims are a burst by themselves.
  - *Claims closed, none active there now* (called "Ground likely open" until 28 December 2026): claims newly in `claims.closed_claim` with under 10% of their shape under open claims, per township. Closed claims without a shape cannot be judged; the run's message counts them.
  - *Notice or Plan:* a case new to BLM's list, whenever BLM made it, and a case that has left the list.
- **Nothing alerts twice.** `app.alert_item` remembers what a run has looked at. The first run alerts on the last 7 days only (`alert_first_run_days`) and takes everything older as known. A later run looks back 30 days (`alert_lookback_days`) plus the days since the state the last run worked from, so a pause, or a source that failed for weeks, loses nothing.
- **First run, 25 December 2026:** 25 alerts. 2 companies (Barrick Mining Corporation 99 claims in T2S R37E, Headwater Gold Inc 32; all inferred holders), 16 bursts (the largest 272 claims in T25N R8E, Idaho, no holder known yet), 3 for ground likely open, 4 new Notices. A second run straight after raised none. A reviewer recomputed all 25 from the base tables: no difference.
- **What the reviews found and what was changed:** the first version remembered a claim the day BLM entered it, before any holder was known, so most company staking would never have alerted; it counted a burst within one run; it missed a case listed long after BLM made it, a claim closing a second time, and anything older than 30 days after a pause. All are corrected and tested (migration 021 empties the alerts of the first version). On the page: dismissing several takes only those shown; inferred holders are said to be inferred; a case shows its number; the keyboard stays in place after a dismissal.
- **Known limits:** a block staked across a township line is counted per township; a block spread over more than 14 days may not reach the threshold; a claim that reopens and closes again between two runs does not alert; `app.alert_item` grows by about 6,000 rows a week and is never pruned; a company alert can follow its staking by weeks, since it waits for a holder.
- Routes: `GET /api/alerts`, `GET /api/alerts/count`, `POST /api/alerts/:id/dismiss`, `POST /api/alerts/:id/restore`, `POST /api/alerts/dismiss` (the ids shown).

### Acceptance checks of Phase 2, 25 December 2026

Step 7. Both pass on the copy of 24 December. Since 26 December the app makes them itself after every sync (`src/sync/checks.js`, step `checks`): counts asked of BLM for the last two whole weeks, the days since and all open claims, and the 20 largest stakers against a second tally. The result stands on the Data health page. A task in Claude's own scheduler that was to do this on 31 December is no longer needed.

- **A week's new claims match BLM's service.** Counts asked of BLM's open-claims service (count only) against `claims.claim`: BLM entered 1,948 claims from 14 to 20 December and 2,328 from 7 to 13 December, 352 since 21 December, 605,411 open in all. The database holds the same four numbers.
- **Top 20 stakers match a separate tally.** A tally written apart from the app's code (every open claim counted for each company, or untagged claimant, among its current holders) gives the same 20 names in the same order with the same counts as the Companies page, both by open claims (Nevada Gold Mines 28,927 to KGHM 2,886) and by claims entered in 90 days (RARE EARTH WORKS 1,108 to Guardian Metal Resources 169). It is a second computation, not the owner's hand tally: the owner may still check a few names against BLM's own reports.

### Falling open page and closed-claims sync, 25 December 2026

The page itself was removed on 28 December 2026: see "Activity and Falling open join the Explorer". What is said of the sync and the measure of the ground stands.

Step 4 of Phase 2, built, reviewed by three independent readers and checked in the browser.

- **The sync (step `closed-claims`, about 2 minutes, weekly, after `claims` and `grid`)** copies BLM's closed-claims layer into `claims.closed_claim`. The layer is a rolling year, so nothing is deleted here: a claim that leaves BLM's list is kept and marked `is_listed = false`. History before 22 December 2025 is in no source the app reads.
- **The closing date is approximate.** BLM publishes no closing date and no reason. `closed_about` is the UTC day BLM last changed the record (`closed_basis = 'blm_modified'`); the earliest one seen is kept, because a later edit would move it. It arrives in batches: 28,904 in June 2026, 18,391 in March, 15,503 in February. A claim this app saw open is never dated before that day. A claim the app saw leave the open layer which BLM's closed list does not hold is stored with the sync date (`'seen'`).
- **A claim in the open layer is not closed.** If BLM's closed list also holds it, it is left out; a stored row is removed, so that a later closing is stored afresh.
- **The ground now (`open_share`)** is the share of the closed claim's shape that the open claims, joined into one area, cover. Under 10% reads "Likely open", 90% and over "Open claims on it", between "Open claims on part". BLM maps a claim as the quarter sections it touches (the median shape is 8 times the recorded acres), so this compares quarter sections, not claim outlines; the page says so. Open claims without a shape are not compared (35 closed claims shown as likely open share a quarter section with one). Land status is not checked on this page; that is the Explorer's and Phase 3's work.
- **Measured:** 77,902 closed claims stored, 47,123 in the 11 states (30,779 elsewhere, mostly Alaska, stored and not shown). Of the 47,123: 28,148 likely open, 4,248 open claims on part, 13,824 open claims on all, 903 without a shape. In the last 90 days 3,838 closed (Arizona 1,991, Colorado 1,132), 1,966 of them likely open. 234 townships hold closed claims and no open one; tile layer `claim-townships` draws those too.
- **The last holder** of a closed claim is known for 523 of them only: those a state listing still named when the app first read it. The historic layer (not loaded) would give names up to March 2025.
- **Payment overdue, may lapse:** open claims in the 11 states whose `next_payment_due` in the listings is before today: 18,065, of which 17,809 were due 1 September 2026. By lead holder's tier: large 4,813, tracked 2,534, untracked 7,052, Private Individuals 3,666. A listing can be weeks behind a payment, so the page says "may lapse".
- **The page** (`/falling-open.html`): the two lists by a switch; for closed claims the period (90 days, 12 months, all stored), a bar per month, and "only ground with no open claim recorded on it now"; for overdue the tier; claim type and state for both. A township report lists up to 50 claims. Routes: `GET /api/falling-open`, `/api/falling-open/setup`, `/api/falling-open/township/:plss_id`.
- A reviewer recomputed 19 filter combinations and 54 township reports with separate SQL, and every closed claim's township and state: no difference. It found that the first measure of the ground added overlapping open claims together (2,725 claims mislabelled); that is corrected and tested.
- Built since: the ranking by prospectivity (Phase 3) and the links that outline a candidate (Phase 4). The holder of older closed claims: the Explorer view "Closed claims by company", 28 December 2026.

### Notices and Plans of Operations, 25 December 2026

The Activity page and its route described here were removed on 28 December 2026: see "Activity and Falling open join the Explorer". The sync and the measurements stand.

Step 5 of Phase 2, built, reviewed with step 4 and checked in the browser.

- **The sync (steps `notices` and `plans`, a few seconds each)** copies BLM's two layers into `claims.operation`, keyed by BLM's case number as written (`NVNV106038148`: state, office, number). BLM lists open cases only (Authorized or Pending); a case that leaves its layer is kept, with `is_listed = false` and the sync that first missed it. Should one case number be in both layers, the plan stands.
- **Measured:** 1,258 Notices and 1,122 Plans, 189 without a shape. Entered by BLM in the last 90 days: 51 Notices and 15 Plans; in 12 months 271 and 67. No case before 22 June 2023 has a true entry day (that is when BLM loaded the old ones). The named party is filled for 1,594; 1,393 cases have no effective date. Commodities are every locatable mineral, not metals alone.
- **On the Activity page:** a dot per case (Notices blue, Plans dark), larger when new in the period. New means entered by BLM in the 90-day or 12-month window; in the year view, the year the case took effect or, without that, the year its status was last decided. Three boxes choose which dots are drawn. A dot opens a report of the case; several cases at one place open as a list; a township report lists its cases. Tier and claim type do not apply to cases; a company or claimant filter narrows them to the cases naming it.
- **Company link:** BLM's name for the party, normalised as claimant names are, is matched to a claimant of the same name: 408 cases link to a company and 566 to an untagged claimant. A reviewer read 116 of the links and found no false one.
- Route: `GET /api/activity/operations` (about 1 MB, every listed case, read with each change of period).

### Activity page, 25 December 2026

Removed on 28 December 2026: see "Activity and Falling open join the Explorer". Kept here for its measurements.

Step 3 of Phase 2, built, reviewed by three independent readers and checked in the browser.

- **What it counts:** open claims per township, for one of three periods. "Entered by BLM in the last 90 days" and "in the last 12 months" use `blm_created` on whole days in UTC, the same cut as the Companies page. "Located in one year" uses the location date, with a slider from 1980 to this year and a bar per year above it. The page names the date in each case. Only open claims exist in the data, so a past year shows what was kept.
- **Filters:** the lead holder's tier (or "no holder known yet"), the claim type, and one company or claimant (every claim it holds, also where another holder leads). The choices are kept in the page's address, so a view can be linked: a company's profile links to its claims on this map.
- **The map** colours the townships of the existing `claim-density` tile layer from counts the page reads as JSON (`GET /api/activity`), through MapLibre's feature state; no new tile layer. Steps: 1 to 4, 5 to 19, 20 to 49, 50 to 199, 200 and more. Beside it, the 20 busiest townships. Choosing a township (`GET /api/activity/township/:plss_id`) shows who holds the new claims there and the latest 25, with a link to the Explorer at that place.
- **A claim's township** is `claims.claim_township`: for a claim with a shape, the township under a point inside it; for a claim placed on sections, the township holding most of them. The `claims-on-grid` step fills it; after migration 016 on another database, run `npm run sync -- claims-on-grid` once (the page says so while the table is empty).
- **Measured:** 578,065 of 605,411 open claims have a township, in 6,250 townships. Of the 27,346 without, 7,596 have no shape and could not be placed (4,828 in Wyoming) and 19,750 lie outside the township grid (Alaska 10,521, South Dakota 9,063). They are counted in the totals and reported as not on the map. Last 90 days: 18,752 claims, 17,299 of them in 867 townships. 42,193 open claims have no location date and are in no year.
- A reviewer recomputed 21 filter combinations and 56 township reports with separate SQL, and every claim's township: no difference. The slowest request took 0.8 seconds.
- Known and left: a few sliver townships narrower than a screen pixel are not drawn below zoom 9, though counted; a claim co-held by a masked person and a named claimant counts under the named one's tier here, while the Companies page's Private Individuals line counts every claim with a masked holder (1,330 against 1,340 in 90 days).

### Explorer, 25 December 2026

- Layers and the zoom they start at: state lines 0; claims per township 3 to 9; single claims and placed claims 10; surface manager 7; designations 5; withdrawals that close land 7; townships 8; sections 11. The map asks for tiles up to zoom 14 and stretches them beyond.
- Tile times on the owner's PC, from the local database: most under 100 ms, the slowest 210 ms (designations at zoom 5). Largest tiles: 370 KB (designations, zoom 5), 245 KB (claims at zoom 10 on the Carlin trend). So no precomputed tiles are needed.
- Below a layer's detail zoom, shapes are simplified to half a pixel before they are cut to the tile.
- Tiles are kept in memory, up to 96 MB, and dropped once a later sync has finished. At most four are built at a time, on their own database connections, so a map full of tiles cannot hold up the pages.
- Surface and designations are stored cut into pieces, so they are drawn without outlines: an outline would show every cut.
- Only withdrawals that close land, or are undecided, are in the tiles. The 40,934 that do not close land (mostly Status Records) are counted in the section report and the first 30 listed.
- "Closed except to metals" withdrawals follow the commodity picked: drawn faint for gold, silver and copper, stronger for rare earths and fluorite, where it is not certain.
- The section report lists surface managers, designations, withdrawals and claims with the share of the section each covers. It leaves out a manager or designation covering under 0.1% (a neighbour that only shares a boundary), and a withdrawal or claim overlapping by under 25 square metres. Where no section is loaded it reports on the point clicked.
- Labels use the browser's own fonts: MapLibre 6 draws text without a font server when the style names none. A township or section label repeats once per tile it crosses.
- MapLibre 6 ships as ES modules only, with its worker in a second file beside it; both are served from `node_modules/maplibre-gl/dist` under `/vendor/maplibre-gl`.
- Find accepts a serial number, the start of a claim name, or `lat, lon`.

### Phase 3, prospectivity: 25 December 2026

Agreed with the owner: the seven steps built in one go, a 5 km radius for mineral records, a 90-day staking window. The other choices below are defaults the owner has not been asked about.

**MRDS.** 304,632 records and 489,082 commodity rows read; 163,804 records lie in the 11 states and 175 just outside, which are kept because they count for cells at the border. Left out of the scores: 537 records that sum up a whole district (record numbers starting with 6) and 17,571 that repeat another record of the same mine: the same name within 500 m (`mrds_duplicate_m`), or names that differ only in a word such as Mine or Prospect within 100 m (`mrds_similar_m`). Names such as "Unnamed Prospect" or "Copper Occurrence" are never matched. A mine counts once per commodity, also where only a repeat names it. 1,313 lie on ground without townships.

**Prospectivity**, 0 to 100, is `w_mrds` times the mineral part plus `w_staking` times the staking part (60/40, editable per commodity). Each part grows with the logarithm, so the first records or claims count most: `100 * ln(1 + n) / ln(1 + full)`, at most 100.

- Mineral part: `full` is 30 records for gold and silver, 20 for copper, 10 for fluorite, 8 for rare earths, near the 95th percentile of the sections with any record nearby. Editable. Every record counts the same, whatever its status or importance. Thorium does not count as rare earth unless its name is added on the page.
- Staking part: claims weighted by tier (3, 2, 1, 0.5; a claim with no known holder counts 1), full at 100 (`staking_full_weight`). It is the same for every commodity, since claims name none. The cell's own claims count too.
- So ground with no matching record never passes 40, and ground with the full number of records is at least 60.

**Availability** is the share of the cell that is BLM or Forest Service surface and under no closing designation, closing withdrawal or open claim. A claim placed without a shape takes its whole section. There are two figures, for metals and for non-metals. Private land is given apart. Townships are worked out themselves, not summed from sections. The overlays snap to a grid of 1e-9 degrees: without it, PostGIS 3.4 with GEOS 3.9 silently lost whole shapes where another only grazed the cell, and 13 sections or more were wrong. Each run now checks that no cell's shares contradict each other and warns if one does. It will not run until every source that closes ground was loaded once. It is an upper bound: 105 closing withdrawals have no shape, 6,914 claims cannot be placed, and mineral estate does not enter it (Phase 5 added Forest Service withdrawals and shows mineral estate beside it). California's private land is stored as undetermined, so it shows as excluded and not as private.

**When it is worked out.** Both steps run in every weekly sync, together about four minutes. A weight edit counts at once; new names or a new full count redo that commodity (gold about 20 seconds); a company edit that touches recent claims redoes the staking part (about 3 seconds). Any of these makes the map drop its old tiles, the browser's copies too, since the tile addresses carry a data version. `npm run companies:load` redoes the staking part as well.

**History.** Each sync keeps availability and the staking part per township and date; each step writes its own part, so a failed one leaves a gap and not last week's figure. Sections keep the latest scores only: 1.2 million rows a week would be too much.

**Acceptance checks, on the copy of 24 December 2026.**

- Known districts (`docs/known-districts.csv`, 25 drafted by the app, for the geologist to correct): 22 score 60 or more for their commodity. Below: Cortez (56, 24 records where 30 are full), Northgate (58, 9 records where 10 are full) and Bear Lodge (19: MRDS holds one rare earth record there). The full counts were not adjusted to make them pass. Bear Lodge shows the known weakness for rare earths; the sources of Phase 5 should help.
- Availability: 20 sections across the 11 states and five cases (open, mostly private, withdrawn or designated, claimed in part, claim placed without a shape) all agree within 5 points with a second method, 400 points per section looked up in the raw layers. So did 249 of 250 more sections drawn at random; the last, a block too narrow for the points, was off by 5.4. `docs/sample-sections.csv` lists them with two empty columns for the geologist's hand check, which also serves Phase 1.

**Explorer.** "Colour the grid by" shows either score, by township to zoom 10 and by section from 11. While it is on, claims are outlines and the surface managers are not drawn. Mineral records of the commodity picked appear from zoom 8. The section report gives both scores with what they are made of, and the ten nearest records.

### Not verified

- `mrdata.usgs.gov` accepts a connection but sends nothing. No longer needed for MRDS (see above) or for USMIN, which is on ArcGIS Online.
- `apps.fs.usda.gov` and `data.fs.usda.gov` do not accept connections from the PC. The Forest Service withdrawals can be read through ArcGIS Hub instead ([docs/phase-5-survey.md](docs/phase-5-survey.md)).
- The refresh schedule of the claimant services and the rule for masking.

Settled since: the grid, surface management and wilderness were loaded by
paging the services, so the bulk download addresses are no longer needed.
Distinct claims per listing are counted at load. 2,483 open claims listed by
the Oregon service lie in Washington.

### Phase 4: survey, 25 December 2026

The owner's decisions are in section 5. Measured before building:

- BLM's PLSS layer 3 holds 15,717,963 cells in the 11 states, so they are not loaded in bulk. One township (481 to 591 cells, about 0.25 MB) comes back in about half a second. `FRSTDIVID` equals our `section_id`; `QSEC` and `QQSEC` were empty in the sampled aliquot parts, so names have to come from other fields or from the cell's position.
- Cutting a section into 16 from its four corners is good in regular sections (half of BLM's aliquot parts within 0.6 m) but not where there are lots: in 22 of 52 surveyed sample sections at least one cell overlapped BLM's by less than 95%. Cut cells are for ground where BLM has none, labelled approximate. 14 of 66 sample sections came back whole, not all of them unsurveyed.
- BLM draws claims as whole aliquot parts: the median lode claim shape is 268 acres, though a lode claim cannot exceed about 20.7. A cell that counts as claimed may be partly free.
- In 400 partly claimed sections cut into 6,400 cells, 44% are free if any touch counts, 59% if under 0.1 acre is ignored, 61% under 1 acre.

### Phase 4: candidates, 25 December 2026

- **Copying cells.** `POST /api/cells` is the only route that reads a government server while the app is used. It asks BLM for one township (6 to 12 seconds the first time), stores it and never asks again. When BLM fails or sends only part, nothing is stored and the page says so. To copy a township again, delete its rows from `land.quarter_quarter` and `land.township_cells`; this fails while a candidate uses one of its cells.
- **Which BLM records are cells.** Types A, B, L, O, V and U, of 0.2 to 200 acres. All other ground (mineral surveys, tracts, unsurveyed townships, townships without sections) is cut into approximate cells of about 40 acres. A block more than 30 cells wide or high, found only offshore, is refused.
- **Judging a cell.** Claimed: open claims cover 0.1 acre of it or more, counting unplaced claims on the quarters they name, or on their section. Closed: at least half of it is closed (`cell_closed_percent`), an own refinement of "closed ground cannot be picked". Closed for 1 to 50%: free in part; it can be picked, and only its open part counts in availability. Private: can be picked, flagged. In 248 sections of 7 townships the availability of the cells agrees with the section scores of Phase 3 within 0.01 points.
- **Saving** judges every cell again on the server and refuses claimed or closed ones by name. Outlining is refused until every claim and land source has been loaded once.
- **Scores.** Availability is that of the outline itself. Prospectivity is that of its sections, weighted by acres, since MRDS positions are not good to 40 acres.
- **After a sync** the step `candidates` marks cells now claimed or closed, clears marks that no longer hold, and raises one alert per candidate for newly marked cells; none for rejected candidates. The page and the exports judge the cells when asked, so they are right even when that step did not run.
- **Acceptance check**, in the browser on real data (NV T18N R53E): a candidate was outlined, saved, reopened, enlarged and saved again, commented on, moved to Reviewing, exported in the three formats and deleted. A claimed cell was refused by the map and, sent directly, by the server. The files were read back by the tests, not in a GIS program: open one in QGIS or Google Earth once.
- **Limits.** BLM draws claims as whole quarter sections, so a claimed cell may be partly free. Candidates exist only in this database: no sync can bring them back, so the daily backup (section 11) is the only second copy.

### Phase 5: survey, 25 December 2026

The sources, corrected figures and the owner's decisions are in
[docs/phase-5-survey.md](docs/phase-5-survey.md).

### Phase 5: more evidence, built 25 December 2026

All four parts are loaded into the real database (migrations 026 to 030), reviewed independently, and corrected.

- **Forest Service withdrawals** (step `usfs-withdrawals`): 2,968 records in the covered states beside BLM's: 2,531 close land, 118 close all but metals, 319 stay open. These are the draft's figures; the geologist's answers followed on 26 December (below, and in [docs/usfs-withdrawal-rules-review.md](docs/usfs-withdrawal-rules-review.md)). Power sites stay open, but licensed or unclear power projects close (248 records, about 189,400 acres). Only 68 records are in California, so its forest ground can still look open wrongly. Hub gives a dated copy; ids change between copies and are followed by name and acreage. A decision on a single withdrawal (`land.withdrawal_case_rule`) that cannot be followed raises a warning.
- **Effect on availability**: metals 217.60 to 216.56 million acres, non-metals 217.13 to 214.57. No section went up.
- **Mine records** (steps `mines-usmin` and one per state): 1,420 records of rare earths and fluorite from ten sources in `geo.mrds`, 852 of them repeats of a mine already recorded. Gold, silver and copper stay on MRDS. Sections with a record nearby: rare earths 20,556, fluorite 29,293 (30,559 before, as fluorine in phosphate rock no longer counts). Idaho's own placers, phosphate fluorine and Wyoming's trace code are shown as "not counted".
- **When two records are one mine** (`markMineRepeats`): the same name within 500 m; the same commodity in two sources within 500 m, unless the state lists the mine itself beside it; the same full name and commodity in two sources within 1,500 m (`mines_same_name_m`). Changed on 26 December 2026, when the lists were widened: two telling names that differ are two mines beyond 100 m, except for rare earths and fluorite, which few places hold; a record of the same name goes before one that shares more commodities; Oregon's workings without a name ("prospect", "adit") join the nearest mine of its own list too, and so do records with one old MRDS number; a repeat of a repeat stays within 1,000 m. The MRDS service does not have the old numbers that Oregon and Montana give, so they cannot be matched to MRDS.
- **Mineral ownership** (steps `minerals-*`, `cell-minerals`): seven states. 27.3 million acres are private land over federal minerals; 6.28 million acres of federal land show none that can be claimed. Neither changes a score. AZ, CA, ID and NV were added from land patents on 29 December 2026. How the codes were read: [docs/mineral-code-review.md](docs/mineral-code-review.md). A few border sections are flagged wrongly.
- **Geochemistry** (steps `geochem`, `township-geochem`): 776,926 USGS samples. Each value is ranked within its medium and method; a township's figure is the average of at least 5 sediment or soil sites, else "not enough samples". Townships with a figure: copper 11,316, rare earths 12,869, silver 11,180, gold 8,972. It is beside the score, never in it.
- **Crude methods.** Much gold and silver was measured by methods that find only rich samples. A find is ranked above all samples in which its method found nothing at or below that value. Those blanks enter the township average at their middle place (`blank_sites`), but do not count towards the 5 sites.
- **How far to trust it.** Compared with townships that hold a mineral record of the commodity, where 0.5 is chance: rare earths 0.66, copper 0.59, silver 0.57, gold 0.55. It is weak evidence, weakest for gold. Figures can also step where one survey ends and another begins.
- **Checks.** 20 of 20 sample sections agree. 23 of 25 known districts reach 60 (22 before): Bear Lodge went from 19 to 60; Cortez has 56 and Northgate 58. The ownership shares of 40 sections agree with random points within 2 percentage points. Reports take about 0.3 seconds.
- **Time and size.** All steps take about 17 minutes. The samples are read again only when the USGS changes them. The database is 4.4 GB, a backup 1.08 GB.

### Forest Service rules answered, 26 December 2026

Migration 031. The decisions, and what the government means by "metals", are in
[docs/usfs-withdrawal-rules-review.md](docs/usfs-withdrawal-rules-review.md).

- Stock driveways and the 1947 oil and gas leasing withdrawal in Wyoming are open. Everything else stays as drafted.
- Ground closed except to metals counts as open to rare earths and fluorite. (Later that day the owner made rare earths plain metals: their warning is gone, fluorite's stays.) The warning is on the map, the section report, the outline, the Candidates page, the exports, Falling open and Commodities.
- Effect: 8,060 more acres open to metals (216.556 to 216.564 million). For rare earths and fluorite the figure is now the same, 216.56 million acres in place of 214.57; the difference, 1.98 million acres, carries the warning.
- Checks after rescoring: 20 of 20 sample sections agree, 23 of 25 known districts reach 60, 251 tests pass.

### The owner's vision for the map and commodities, 26 December 2026

In the owner's words, shortened: open the map, pick a commodity, and see the townships, sections or
quarter-quarter sections (by zoom) where claims could be staked because the geological
probability of finding it is high. More commodities will be added, by price, market and the
government's list of critical minerals. The Commodities page becomes the tracker of prices and
the place to add and remove the commodities followed.

What the build lacked for this, measured the same day, before step 1 below:

- Prospectivity and availability are two separate colours of the grid; no view joins them. Sections with a mineral score of 60 or more that are also at least half likely open: gold 26,121, silver 19,589, copper 17,668, fluorite 2,267, rare earths 1,924.
- The score mixes in recent staking of any commodity (40%). Sections that reach 40 with no mineral record of the commodity nearby: rare earths 2,859, fluorite 2,767, copper 1,138, gold 868, silver 843.
- 40-acre cells exist only where a township was outlined (14 so far), and carry the score of their section.
- Commodities cannot be added or removed in the app. MRDS holds the names of most others already (lead 19,490 records, uranium 12,584, zinc 12,045, tungsten 4,885, antimony 1,961). Fixed in code: the elements read from the USGS samples (`src/sync/geochem.js`) and some texts of the Explorer. The newer state mine lists were read for rare earths and fluorite only.
- No prices. Candidate sources: the yearly prices of the USGS Mineral Commodity Summaries (data release marked CC0), and the World Bank's monthly price file, whose licence is not confirmed.

The proposal, in steps, stopping after each for the owner to look:

1. **Ground to stake** (owner: "Build step 1"). Built 26 December 2026, see below.
2. **40-acre cells when zooming in** (owner: "Do step 2 … copying a township's cells from BLM once"). Built 26 December 2026, see below.
3. **Adding and removing commodities.** Built 26 December 2026, see below. As planned: from the names already in the mineral records, with the government's 2025 list of 60 critical minerals marked, and potash, phosphate and coal marked "leased, not staked". Removing hides a commodity and keeps its candidates.
4. Prices on the Commodities page. They never change the geology score.
5. Better geology later: rock types, faults, more samples.

**Step 1, Ground to stake.** The Explorer opens on it in every new browser tab; another colour is kept while the tab is open.

- It colours sections with a mineral score of 60 or more that are at least 50% likely open, both rounded as shown. Below zoom 11 it colours townships by how many such sections they hold (1, 5, 10, 20), never by their own averages: evidence in one corner and open land in another is not good ground. A click on a coloured township zooms in to its sections.
- Geology alone ranks it. Claims entered in the last 90 days there or nearby are a hatch over the colour, with its own tick box. Prospectivity, Falling open and Candidates still use the blended score.
- Found: gold 27,064 sections in 3,037 townships, silver 20,309 in 2,459, copper 18,265 in 2,330, fluorite 2,349 in 322, rare earths 1,968 in 240. More than the figures above because rounding comes first.
- Paler: ground open only if the commodity counts as a metal (16 sections for fluorite, 5 for rare earths).
- Mineral ownership does not decide, but the report then says "Yes, not certain" where half or more of the section shows no federal minerals (242 sections for gold).
- Limits: the evidence is known mines and prospects, so unexplored ground stays blank. Some unsurveyed townships, mostly in California, are one piece in the grid; since 30 December 2026 they are ranked by squares (see below).
- The counts are rebuilt by each sync of either score, by edits on the Commodities page and when `is_metal` or `metals_doubt` changes. After changing one of the two settings by hand, run `SELECT app.rebuild_township_ground();`.
- Own tile layers `township-ground` and `section-ground` hold only the good ground: the opening map takes about 0.2 seconds a tile, against 1.5 with `township-scores`.
- Reviewed independently; the confirmed findings are fixed (033 and the wording).

**Step 2, 40-acre cells.** From zoom 13, Ground to stake is drawn by 40-acre cell.

- Copied from BLM: only townships with a section in view that has enough evidence for the commodity picked and any open ground, nearest the middle first, one at a time, after the map has rested 0.6 seconds. Never twice. Until then, or when BLM fails, the sections stay and the panel says so, with a button to try again.
- A cell's evidence is its own: mineral records there or within 5 km of its edge, counted as for a section. In good sections 5 to 40% of the cells fall below 60. The positions of old records are not good to 40 acres, so it is a finer cut of the same evidence, not a finer map of the ore.
- Coloured only if at least 50% likely open with no open claim of 0.1 acre or more on it. A claim without a shape closes every cell of its section here, as in the section's score; outlining still counts only the quarter named.
- The hatch of recent staking is that of the section. Dashed cells are approximate. A click gives the cell's own answer above the section's report.
- Judged when asked for (1.3 to 3.6 seconds a township, one at a time), then held in memory until a sync finishes or a score changes. Nothing new is stored but BLM's cells.
- Townships without sections in the grid are not judged by cell, as they are not by section.

**Step 3, adding and removing commodities.** On the Commodities page. Not in Phase 5's data: nothing new is copied.

- **What can be added:** 76 minerals of `app.mineral`, grouped from the names in the mineral records; one with no record is not offered. At most 25 are followed at once (each adds to every sync; 20 were measured and cost little). Adding takes about 5 to 10 seconds.
- **Only MRDS, up to 2011,** gives evidence for the new ones. The newer USGS and state records were read for rare earths and fluorite alone, so the lithium map, for one, misses the finds since 2011 (326 sections in 52 townships).
- **How it is held** (`holding`): staked with a claim, depends on the kind, leased, or sold by BLM. Leased and sold ones have no ground to stake, no outline and no ranking on Falling open, and say why. From BLM's pages and 43 CFR 3501.5 and 3830.12, read 26 December 2026. **A first reading, for the geologist to check.**
- **Metals:** the owner's rule, that whatever is claimed counts as a metal, is applied to the new ones too, with the same kind of warning as for fluorite where no ruling was found (lithium, beryllium, arsenic) or the mineral is plainly nonmetallic (barite, graphite, gemstones). Metals such as lead and uranium carry none.
- **Critical** marks the USGS list of 6 November 2025. Of the first five: silver, copper, rare earths and fluorite, not gold (corrected). Coal is not marked, since only metallurgical coal is listed; its note says so.
- **Removing** sets `removed_at`. Settings, scores and candidates stay, and syncs keep the scores fresh, so adding it again is immediate. It stays on the Explorer, marked, while a candidate is for it. No new candidate can be made for it.
- **Records for a full score** start from a curve through the four figures set by hand (gold 30, copper 20, fluorite 10, rare earths 8) and can be edited.
- Smelters and refineries with a name of their own in MRDS (`Aluminum, Contained or Metal`) are left out. Plants under the plain name still count, as before.

**Step 4, prices.** At the top of the Commodities page. Yearly averages from the USGS Mineral Commodity Summaries data release (ScienceBase, CC0); no score reads them.

- The release of 2026 gives 799 price rows, 173 series, 2021 to 2025, 2025 mostly estimated. Every row is stored; `src/prices.js` picks 99 series for 67 of the 76 minerals. A series is shown only when its words match exactly one row.
- Each sync asks for the newest release and reads the file only when its checksum differs. One release at a time: a later one can revise earlier years (or change their basis: lithium is now adjusted for inflation), so releases are never mixed. A changed layout is refused and the earlier prices stay. A series that is no longer found, or that has another unit, is a warning on Data health and is said on the page. The layout did change in 2026, so expect it again.
- The file is Windows text, not UTF-8. Its unit for manganese says metric ton where it means a metric ton unit (10 kg). "Estimated" is judged only by a note that opens with the word.
- **No price there:** uranium, and gemstones, dimension stone, coal, olivine, vermiculite, wollastonite, limestone, corundum and emery.
- **Closer prices, built 26 December 2026.** The owner chose the Central Bank of Chile, and asked to see which prices are rising, against 1 week, 2 weeks, 1, 3 and 6 months ago, with a way from there to open ground. The Commodities page opens with that table: copper, gold, silver (daily) and lithium carbonate (weekly), sorted by the strongest rise over the time picked. The other commodities followed stand below with their yearly change. "Ground to stake" links to the Explorer (`?colour=ground&commodity=cu`).
  - *Compared* with the last price on or before the day, no more than 5 days earlier (10 for months); else "not known". Counted from the newest price, not from today.
  - *Read* when 12 hours have passed, also while the app stays open (`keepOften`), six hours apart after a failure. Five years until a year is stored, then the last 60 days again, so a price put right is taken over. A price 4 times the one before, dates out of place or an answer cut short is refused, and that metal keeps its prices. A price older than 21 days is marked old and left out of the comparison in words.
  - *Token.* The owner's own, in `.env` as `BCCH_TOKEN`, valid for a year. The bank wants it in the address, so no address or text of a network error may reach a message. Without one the step is left out and the page says how to get one.
  - *Dates.* The bank dates some prices to its next working day, a few days ahead. It does not explain this.
  - *Must be shown:* the bank as the source. For LME data it says to check with the LME.
  - *Tested with made-up answers only*, in the form the bank documents. What it answers for an unknown series is not known.
  - Other sources are in [docs/price-sources.md](docs/price-sources.md).
- **Monthly prices, in use since 26 December 2026.** The owner: "We could just use the monthly prices from the World Bank in the meantime." No account. The Pink Sheet file gives gold, silver, copper, platinum, aluminum, lead, zinc, nickel, tin, iron ore, phosphate, potash and Australian coal, as averages of a month; the first load went to November 2026. They fill the same table; a daily price takes the place of a monthly one once it is there and not old.
  - *Compared* with 1, 3 and 6 months before. A month's average says nothing of 1 or 2 weeks, and the page says "Monthly price" there.
  - *Read* once a day; a new month is out about the second working day of the next. Five years are kept and replaced whole, since the bank corrects earlier months.
  - *Checked:* the sheet and each column are found by name, and the unit must be the known one; otherwise that mineral keeps its earlier prices and a warning says why.
  - *Units:* stored as published; the base metals are shown per pound. Iron ore is per dry ton (62% iron) by the file's description, though the head of its column says dmtu.
  - *Licence:* the World Bank's Data Catalog marks the prices CC BY 4.0 (entry 0038238). Some come from Bloomberg and the LME, which say nothing about it.
  - Rare earths and fluorite are not in it: they still have the yearly USGS price only.

**Step 5, better evidence, pieces 1 to 3.** The survey is [docs/step-5-geology-survey.md](docs/step-5-geology-survey.md).

- *Mine records.* The ten newer lists give all 76 minerals, and New Mexico's uranium layers are read. Good sections grew by 10% for gold, silver by 10%, copper 9%, rare earths 7%, fluorite 4%, without Wyoming. The checks are as before: 23 of 25 districts, 20 of 20 sections.
- *Traps in the lists.* Nevada's samples of ordinary ground (lithium without production or resource, and "Sample Site") are shown, not counted (`why_not = 'sample'`). Wyoming's `T` stays a trace. Oregon's rhenium with the sign Rh is rhodium. Utah's and Nevada's unexplained codes are left out. Uranium, thorium, vanadium, rare earths and fluorite are the only minerals read from Colorado's descriptions.
- *Lode and placer.* From a field of the source where it has one, else from the words in the name. Most MRDS records say neither; there the word of a state's record of the same mine is taken (`repeat_kind`). A fossil beach in sandstone is no placer.
- *Known deposits.* USGS Critical Mineral Deposits, version 3.0: 889 in or near the states, 609 with a documented resource. It adds colour to 934 sections for copper, 1,162 silver, 172 rare earths, 131 fluorite. Gold is not on the list. One point per deposit; a resource can be of any of the minerals named.
- *Sample figures.* For 27 more minerals, sediment and soil only, ranks only. Each passed a test against known mines, in all states together and within them; the result is shown beside the figure (`TESTED` in `src/sync/geochem.js`). Vanadium, titanium, zirconium, platinum and potash failed and say so. Ten more have too few known mines to test. It is a figure of the township, never of a section.

### Open items worked through, 26 December 2026

- **Claims coloured by claimant.** "Coloured by" under Open claims on the Explorer: kind of claim (as before) or claimant, in the five groups of the Activity page. Placers keep a white edge. A change of a company's tier redraws the map.
- **Withdrawals that leave land open**, a layer that is off at first: those in force only. The 39,070 old Status Records cover most of the West and are counted in the report instead.
- **Withdrawals without a shape.** 84 of the 105 have a land description, but it often names one section for a case of thousands of acres (WAOR105941022: section 13, 16,682 acres), and only 4 of the 84 name a section in the grid. So none is drawn or counted from its description. The report names them in the townships they mention (72 cases), and warns at the top when one names the very section. The rest stay a number under the map's layers: 21 have no description, 12 name a township the grid does not hold. A case of type wilderness is usually counted already, as a designation.
- **Land descriptions.** `quartersOf` reads lists in words, `¼` and `½`, spaces inside `NE 1/4` and compass words. It changes 103 of 1.3 million listings, each looked at. Half of a lot gives no quarter any more, since the lot's place is not known. Availability counts the whole section, so no score depends on it. The stored listings follow with the next weekly sync.
- **BLM's wilderness cases (232107)** in force cover 10.93 million acres; 1.95 million of them lie outside every wilderness, monument and other closed area, 1.78 million on Forest Service land. BLM draws them by whole sections, so they reach past the true boundary. They close that ground all the same. At most 421 sections with good evidence of gold, 394 of silver and 362 of copper are under half open partly for this reason. The largest, Lake Tahoe Basin (CACA106281351, 106,231 acres outside), is no wilderness, so its code may be wrong but its closure may be real.
- **The owner's list of services** ([docs/Services.docx](docs/Services.docx)) compared with the app's sources: BLM's layers, MRDS, USMIN and the samples come from it. Added since: claim listings per state (claimant names), mines per state (after 2011) and mineral ownership per state. Not used yet: geologic maps, faults, acquisitions, sales, leases and rights-of-way.

### Four more mine lists, 26 December 2026

Built on the owner's word ("Build the mine lists") from [docs/state-sources-survey.md](docs/state-sources-survey.md): the first four of its ten sources. Migrations 042 and 043; readers in `src/sync/mines.js`; reviewed twice, by independent reviewers, against the raw data.

| Step | Records | Repeat a mine already there | Read again |
| --- | --- | --- | --- |
| `mines-nv-gold` (Nevada gold and silver deposits, to 2005) | 1,062 | 638 | finished list, loaded once |
| `mines-wy-u` (Wyoming uranium) | 1,252 | 397 | weekly |
| `mines-nm-lists` (New Mexico rare earth, tungsten and lithium mines, three Excel files) | 486 | 403 | finished files, loaded once |
| `mines-co-aml` (Colorado's field inventory of abandoned workings) | 1,320 | 665 | finished list, loaded once |

- **Effect**, sections that are likely open and have evidence of 60 or more: gold in Nevada 10,898 to 11,510 and Colorado 4,592 to 5,123; silver Nevada 9,669 to 10,099, Colorado 4,742 to 5,231; copper Colorado 3,771 to 4,037; fluorite New Mexico 1,429 to 1,498, Colorado 484 to 521; rare earths New Mexico 518 to 635. A few fell because records of one mine are now recognised as such: 16 for rare earths in New Mexico, 9 each for gold and silver in Washington, 2 copper in New Mexico, 1 silver in Idaho. Known districts 24 of 25 (was 23); Northgate, fluorite, is at 58.
- **Shown, not counted**: Wyoming analyses under 500 ppm uranium and radiation-only readings (`URANIUM_PPM`), uranium in phosphate rock, vanadium marked as a by-product without an amount, a Nevada point for a group whose deposits are listed one by one, and five records whose own township lies kilometres from their point (`MISPLACED`). Left out: Wyoming's unverified places, openings Colorado searched for and did not find, and quarried stone.
- **Uncertain places**: Wyoming plots a place it is unsure of once in every section it may lie in; that is one record at the middle point, and the note says so. "Two locations" stay two.
- **When two records are one mine**, changed for all lists: a second name the source gives counts like the name; "Jack No. 2" is "Jack #2"; "Long Park 1" is not "Long Park 15"; a mine whose name differs only in a word such as Mine goes before a neighbour without a name; New Mexico's stated MRDS numbers are followed up to 3 km (`mines_same_number_m`), unless a record of the mine's own name lies on the spot. Mines that Wyoming and New Mexico list one by one are never joined through one nameless record. 343 joins of the older lists changed; they were read one by one against what they were.
- **Colorado's areas** join a mine of the same metal within 500 m whatever the name, because the survey names a gulch or a ridge. A metal that a mine beside the area already counts for is not counted again (`beside`).
- The tests now fail when a loader reads a field it did not ask the service for. A fix for Wyoming passed its test and yet did nothing, because two fields were not requested.

### Six sources beside the scores, 26 December 2026

Built on the owner's word ("Build the other six sources, shown beside the scores"). Migration 044. No score, ranking or alert reads them; a test guards that. Three map layers, off at first: More analyses (squares), Technical reports, Industrial mineral potential. The report of a section has a block for each, for the commodity picked.

| Step | Stored | Read again |
| --- | --- | --- |
| `assays-emri` (USGS Earth MRI, version 12) | 4,896 analyses | weekly, only if the file changed |
| `assays-nm` (New Mexico critical minerals) | 2,939, of which 213 repeat one of Earth MRI and are hidden | finished file, loaded once |
| `assays-or` (Oregon, 1937 to 1985) | 10,995 of 15,405; the rest have no usable place or no usable result | finished list, loaded once |
| `reports-nv` (technical reports) | 861 | weekly |
| `potential-ut` (bentonite, dolomite, gypsum, limestone, phosphate, potash, silica) | 4,899 areas ranked high or moderate | weekly, only if changed |
| `mines-ut` (already there) | geology of each mine: deposit model, host rock, alteration, structure | weekly |

- **Oregon, people**: names, addresses and directions in the file are never asked for, and the scans are not linked, because they show names and home addresses. The free text named people too, once with a street address: `src/sync/oregon-text.js` drops every phrase that could name a person, and with it now and then a harmless word. A mine or claim called after somebody keeps its name unless the text says that the ground is theirs.
- **Oregon, figures**: impossible ones are left out: silver of the AQG sheets, gold and silver "in %" below one, nickel above 20%, and the higher of two columns that disagree threefold. A scan of an AQG sheet would settle the first. A place is known only to the section or its quarter. Its codes were read off the laboratory's own sheets: N is nil, L a trace, R1 to R6 ranges of a power of ten.
- **New Mexico** mixes units. Gold is in ppb under five project names (Gallinas and its variants, Cornudas Mountains), proven against Earth MRI and USGS samples; for 462 samples the unit is uncertain and the gold was left out. Fluorine comes in percent and ppm, told apart by size.
- **High and highest** on the map are the top quarter and twentieth of these analyses themselves. People took them where they hoped for ore, so ordinary rock is not in the comparison.
- Concentrates, black sand, slag, amalgam and bullion are marked "concentrated", listed last and never coloured as high; gold above 1% counts as such.
- Reviewed twice by independent reviewers against the raw files; 24 faults found and fixed before anything was loaded.
- **Utah's areas** do not say what is poor: unranked ground is left out. Alunite, four points, was not taken. Most of these minerals are leased or sold, not claimed; the report says which.
- **Nevada's reports**: the links on the state's own server did not open from here on 26 December 2026.

### Companies corrected, 26 December 2026

- The owner asked for a correct company list. All proposals in `docs/claimant-company-review.csv` were checked against filings, annual reports and releases, and each change a second time by someone who tried to refute it: 141 proposed, 128 upheld, 11 corrected, 2 not proven and dropped (UC Holdings, Nevada Royalty: each under its own name).
- Among the changes: Au-Reka Gold is i-80 Gold's, not McEwen's; Pilot Goldstrike went to Heliostar; Gold Standard Ventures to Equinox; Idaho Champion Resources is Idaho Strategic's; market values are of 24 December 2026.
- Loaded with `npm run companies:load`: 209 companies, 360 claimant names. A corrected ticker or name keeps the company's row, its alerts and what the owner set (`followKeys` in `src/companies/review-file.js`). A company the file no longer names is removed unless the owner set it; one the owner deleted does not come back. All stay provisional until the owner saves them.
- A claimant without a known owner stands under its own legal name, marked `unverified`. NEDEEL was not looked up anywhere: the owner knows it.

### The app keeps itself fresh, 26 December 2026

- Claude has no part in keeping the data fresh. The app looks at start and every half hour, a source tried in vain is left a while, and what falls due within two days is read along. `npm run sync -- --due` does the same without the app, for a Windows task; what it did is in `data/scheduled-sync.log`, and Data health shows a failure. A sync process holds a lock of its own from start to end, so two never share the work.
- Step `checks` compares the copy with BLM's own counts after each sync. First run: all four counts equal (605,411 open claims), and the 20 largest stakers agree. When the claims are older than 36 hours only whole weeks are compared; when BLM does not answer the step fails and is tried again the next day.

### Arizona survey, 26 December 2026

- The owner: it is publicly available, use it. Loaded once, as dated editions (`src/sync/arizona.js`, migrations 046 and 047): 34 mines at work of metals and industrial minerals (OFR-25-05), 365 drill cores (OFR-25-08), 1,271 mineral districts (CM-25-B).
- **All shown only.** The mines add no place the app lacks: each is there by name, up to 9 km away, so counting them would count twice. A core shows that someone looked. Districts never feed a score or a search.
- **Terms**, for the owner to know: the survey's pages say "All rights reserved" and give no open licence. The data stays in this database; it is not in the repository and must not be passed on.
- Left out: copies of MRDS and MILS, breccia pipes, 144 reanalysed samples, and scans. `Arizona Fluorspar` (1971, repository.arizona.edu/handle/10150/629216) names some 5 places without a fluorite record nearby: read in full, nothing to add.

### Rules checked against the law, 26 December 2026

The draft rules, ownership codes and mineral notes were compared with laws, orders and rulings, each finding by a second reader. Migration 048 holds what came of it, and closed 4,282 sections. **The owner took those closures back the same day (next part): the ground is open again, with a warning on the map.** What stays of 048: the drawn Wyoming outline, the ownership codes, the mineral notes, and the case rules for Piedra, Roubideau, El Mirage and Placitas, which BLM's service shows closed anyway.

- **Southwest Wyoming, oil shale land.** BLM's largest case, oil shale WYWY105904564, has no outline. Public Land Order 4522 (1968) lists the land: 233 townships, 6,673 sections, checked against the printed page. The app draws the case from that list on the grid (`land.withdrawal_listed_order`, `land.withdrawal_listed_land`, `land.draw_listed_outlines()`), says so in the report, and gives way if BLM ever publishes an outline. Public Land Order 7726 (2009) says the closure still stands, but speaks of 6.0 million acres; the list draws 4.2 million, private land included. **Some closed land there may still be missing.**
- **Ownership codes**: Utah's older reconveyed land and tribal surface, and Montana's reconveyed land, now read as undetermined (some 824,000 acres). That adds the ownership flag, not a lower score.
- **Minerals nobody follows yet**: lithium and aluminum are partly leased, and 21 minerals carry a new or stronger warning under "closed except to metals". Of all, a ruling names only gold, silver, copper, iron, tin, lead, zinc, nickel and uranium as metals.
- **Openings that look right but wait for the Master Title Plat.** A closing note on BLM's records bars claims even when it is wrong or out of date (Kosanke v. Interior, D.C. Cir. 1998). Ruby Mountains NVNV106695370 (3 sections, about leasing only) is the one best proven. Others: Upper Pecos NMNM106385733 (189 sections; cancelled, 91 FR 17305), Potash Reserve 6 NMNM106092937 (1,973), Grand Staircase UTUT106280678 (1,352; lawsuits running), Wyoming driveways WYWY106163350 (521) and sagebrush WYWY105891672 (259).
- **Colorado's part of Order 4522.** Order 7516 (2002) released only named townships; for 1,174 sections in the others no release was found, and 1,024 of them read as half open or more. BLM's records there are old Status Records, `COC    001269` parts 02, 04, 05 and 08, now drawn with the warning. None is ground to stake.
- **Look again after 15 January 2027:** Amargosa, NVNV106391927, ends then.
- **Defaults measured**, sections of ground to stake if the count for a full record score is halved / as now / doubled: silver 29,655 / 21,959 / 13,717; gold 37,964 / 29,227 / 19,178; copper 29,161 / 19,451 / 12,337; fluorite 5,981 / 2,429 / 1,416; rare earths 3,688 / 2,158 / 1,192. Measured apart from the app's own count, so "as now" differs by a few per cent.
- **Arizona fluorspar report of 1971** read in full: nothing to add.
- Sample exports of a made-up candidate are in `data/export-samples` (not in git) for the owner to open.

### Doubtful ground stays open, 26 December 2026

**The owner's rule: ground counts as open unless a map service shows it closed.** Where only an order or the Master Title Plat could tell, the app draws the ground over the map with a warning, and the user decides whether to claim. Do not turn such a doubt into a closure again.

- Migrations 049 and 050. `land.withdrawal.plat_note` holds why to check, `plat_effect` what the case would close (everything, or all but metals); `land.apply_withdrawal_rules()` sets both, and a rule for one case can bring its own (`land.withdrawal_case_rule`).
- Marked: the Wyoming case, the four Colorado parts, Potash Reserve 7, and every case open only because BLM's segregation field says NONE although its type normally closes land.
- **Where the user meets it:** the layer "Check before staking" (on at first, striped, also over Ground to stake and while outlining); the section report, with the reason and the cases; the 40-acre cell; the outline panel; the candidate page; and every exported file. A case that spares metals warns only for minerals that are not surely metals.
- **No service gives whole Master Title Plats as data** for any of the 11 states (searched 26 December 2026). Parts of what they show, such as exchanges and closures for sales, are public on a second BLM server (last part of this section). Idaho and Colorado publish georeferenced scans, which a person can read and the app cannot; California and Nevada ask for a token. No layer holds opening orders.
- Scandium counts as a metal (owner, 26 December 2026), as it already did. Wyoming's mines wait for the survey's website; the 2019 copy is not used (owner).

### National Forest areas closed by law, 26 December 2026 (migrations 051 and 052)

The owner approved closing Forest Service monuments, recreation areas and the like, but only where a law does so. Each law or proclamation was read by one reader and checked by a second.

- **`land.area_law` decides area by area**: `closes` (46), `check` (3: open, striped, with a warning) or `open` (10, not loaded). The law is cited in the section report. All rows are `reviewed = false`.
- **Outlines** come from the USGS inventory PAD-US 4.1 (source `usfs_designated`, step `forest-areas`), whose Forest Service outlines date from October 2024; the Forest Service's own server does not answer. The step stops, and changes nothing, if a listed area is missing from the source. An area that shrinks is reported. A new monument or recreation area is reported in Data health and stays open until its law is read.
- **Sáttítla Highlands** (January 2025) is newer than PAD-US. Its outline is a public copy on a private account (source `sattitla`, loaded once): 229,371 acres, against 224,676 federal acres in the proclamation.
- **Open by their own law**: Saint Francis Dam, Arapaho, Molas Pass, Mount Baker (BLM records a closure on both all the same, and it counts), Rattlesnake, North Cascades Scenic Area, and the Columbia River Gorge outside its four special management areas. BLM or wilderness records still close parts of these. Blue Range Primitive Area and Bridgeport Winter Recreation Area are open too and not listed.
- **Bears Ears** is not taken from PAD-US, which has the outline from before the reduction of 13 July 2026 (Proclamation 11043). BLM's layer has the present one.
- **Marked "Check before staking"**: Crystal Springs Watershed (closes once a land exchange is complete), Moore Wild Steelhead area (faulty wording), and Sheep Mountain Game Refuge (no word on claims).
- **Left to the records that already close them** (052): Hermosa Creek, whose law spares two parcels, and Tahquitz Game Refuge.
- **Result**: 5,651 sections lost availability and none gained; ground to stake is now silver 22,511, gold 29,687, copper 19,655, fluorite 2,513, rare earths 2,196 sections. 20 of 20 sample sections agree and 24 of 25 known districts pass, as before.
- **Small known difference**: the Special Mining Management Zone at Clear Creek, Idaho, is open to cobalt inside a wilderness and is drawn closed.

### Strips along wild rivers, 27 December 2026 (migration 053)

- **The rule**: federal land within a quarter mile of a river classed wild is closed to lode and placer claims (16 U.S.C. 1280(a)(iii)). A scenic or recreational river stays open unless its own law closes it: Chetco, Whychus, Elk, Molalla, Nestucca, Merced, East Fork Jemez, Pecos, six small Oregon rivers and the Rogue tributaries of 2019. `land.river_law` lists those, each checked against the Code; all are `reviewed = false`.
- **Sources**: the Forest Service's corridors of October 2024 in PAD-US 4.1 (step `forest-rivers`), closed as published, though a few reach further than a quarter mile (some 11,000 open acres in all); and BLM's lines, read live (step `rivers`), a quarter mile on each side of the line, not of the bank. Both keep every class in `land.river`; `land.draw_rivers()` makes the closures.
- **BLM's classes are not always right.** Where the Forest Service draws a corridor of the same river, its class decides. For the Saint Joe (wild and recreational swapped), the Smith and Fuller Mill Creek nothing is closed from BLM's lines. BLM also draws the scenic end of the Rio Chama as wild (about 6 open acres) and part of the wild Surprise Canyon as recreational (no open ground).
- A listed river that vanishes, or a class nobody knows, stops the step. A river of which less is closed than before, and a new river that is not wild, are reported.
- **Result**: 894 sections lost availability and none gained; 214 went from half open or more to less (OR 96, CA 92, ID 16). Ground to stake is now silver 22,495, gold 29,616, copper 19,650, fluorite 2,513, rare earths 2,196 sections. The checks agree as before.
- **Not drawn**: about ten western rivers whose study was never reported to Congress, so that 16 U.S.C. 1280(b) may still close a quarter mile along them (Klickitat, Blue, Chewaucan, North Fork Malheur, Steamboat Creek, South Fork McKenzie, Little Sur, Matilija, Lopez, Sespe above its designated part, North Fork Merced, 8 miles of the Rio Grande); withdrawals on record cover the Klickitat, North Fork Malheur and parts of Steamboat Creek. On the Salmon in Idaho, its tributaries and the Middle Fork, dredge and placer mining in the bed is banned (1274(a)(24)(E)); that is not a closure and the app does not say it.
- **To know**: BLM records closing cases for the Klickitat (169,956 acres) and the Skagit (51,071), which the river law alone does not close. The app follows BLM.

### Las Vegas Valley and acquired land, 27 December 2026 (migration 054)

- **Las Vegas Valley: closed.** Public Law 105-263, section 4(c), takes the federal land inside the disposal boundary out of the mining laws; the map in force is that of 17 September 2012 (Public Law 113-291, section 3092(g)). Step `las-vegas` reads Clark County's copy, credited to BLM, because BLM's own service asks for a login. That it is the 2012 map is an inference. The step stops when the area is not 318,000 to 332,000 acres. Layer 0 of the same service (rural areas) is not closed by this law: do not load it.
- Nearly all of the valley was closed already: 32 sections lost availability, none gained, and the ground to stake did not change. An earlier note here said 20,400 open acres; measured again it was about 1,000.
- **Acquired land: a warning, never a closure.** Step `acquired-land` reads 13,623 parcels the Forest Service lists as "Acquired" in AZ, CA, CO, ID, NV, NM, OR, WA and WY (kind `acquired_land` with a `plat_note`). MT and UT are left out: BLM's mineral maps tell acquired minerals apart there. In OR and WA they do too, but call much of this land plain federal minerals, so the two records disagree and the warning stays. About 3 million open acres carry it (a 6% sample of sections): OR 1.0 million, CO 640,000, CA 330,000, ID 325,000, NM 318,000, WA 266,000, WY 239,000, NV 112,000, AZ 12,000. It answers the national grasslands.
- The warning now reads "may not be open to claims". Its share leaves out ground that something else closes, and counts overlapping parts once.
- Not built: BLM's own acquisitions, a weak hint; land given to BLM opens only by an order (43 CFR 2091.8), some 34,000 open acres in CA and under 7,000 in each other state.

### Rules page, 27 December 2026 (migration 055)

The owner's idea: one page for every land layer, general to specific. **National cases, then State cases, which replace National ones, then Special cases, which replace both.** Settings: Closed, Metals only (withdrawals), Conditional (open with a warning), Open.

- **Where it lives.** `app.land_rule` holds only the owner's settings; without one, a layer counts as the app reads it. `src/land-rules.js` lays them over the columns every score, map and report already read, and keeps what was there in `was` and `geom_full`. `liftRules` puts it back.
- **Every sync that stores land works inside `underRules`**: the settings come off, the sync compares and replaces the source's own values, and they go on again. New code that writes `land.surface`, `land.designation` or `land.withdrawal` must do the same. `npm run db:migrate` does it for migrations.
- **Different layers on the same ground: the strictest wins.** An area of the owner's own, or a Special setting ticked "also set aside other closures", decides its ground instead: what ranks lower is cut away inside it.
- **The app's own reading of one named area or case** (`land.area_law`, Las Vegas, `land.withdrawal_case_rule`) ranks above a State setting. Only a Special setting replaces it.
- **Locks** (`CAPS` in `src/land-rules.js`): wilderness, monuments, conservation areas, wild rivers, parks, refuges, reservations, military, state and local land stay closed whatever is set. Withdrawal types drawn over parks, refuges, wilderness, monuments, tribal and military land are locked too. Private and other federal land, other areas set apart by law, withdrawals along wild rivers, and places closed by a law read by name go no further than Conditional; an Open area drawn over them leaves the warning. ACECs can be opened: closing them is the owner's rule, not the law's.
- **Names.** A setting on one withdrawal case goes by its number (`BLM:case`), so it survives a change of type or status. One name used for areas in several states can be set per state.
- **State settings** go by the state in which a mapped piece mostly lies; a piece across the line is not split.
- **Independent review, 27 December 2026.** Four reviewers and four checkers; every defect that was confirmed was fixed, except the pieces across a state line above (some 5,500 acres were found in two places). The worst: an Open area could remove the warning on another agency's land.
- **Preview** applies the change in a transaction, scores the sections touched and rolls back. Up to about 2,500 sections are counted exactly; more are sampled, and the page says "about". It takes up to half a minute.
- **Apply** starts the steps `rules` and `candidates`: only the states touched are scored again (Nevada takes about 2.5 minutes). `app.land_rule_state` remembers what is still to do, so a run that was cut off is taken up again by the usual look for work that is due.
- **Own areas** come from GeoJSON, KML, KMZ or a zipped shapefile, or once from a public ArcGIS layer (`src/area-source.js`), with "Read again" by hand. The app does not ask the address by itself.
- Lincoln and White Pine counties stand on the page as undecided, with a button that loads them.

### A shorter Explorer, 27 December 2026

The owner asked for less text. Agreed in two steps, display only: no data, score or map colour changes.

- **Step 1, the panel: built.** The 19 layers are in five groups that fold (Claims, Land, Minerals, For reference, Map); only Claims starts open, and the browser remembers the rest (`panels` in `nvr.explorer`). A key shows only while its layer is on. A layer that is ticked but not drawn, or drawn as outlines only, says so (`drawPanel`, from the same `UNDER_CELLS` and `UNDER_SCORES` that hide it).
- Below the colours stays what to click and what to beware of (`groundNote`); how ground is judged and what is missing is under "About this map" (`groundAbout`). A new warning belongs in the first.
- **Step 2, the section report: built.** It opens with the answer, Ground to stake: Yes, "Yes, not certain", "Near a known deposit" or No, with the reason (`sectionAnswer`; `cellAnswer` first when a 40-acre cell is clicked). The owner agreed to an answer at the top on 27 December 2026; before, the report gave facts "without a verdict". It never says confirmed.
- Then four facts (claims, surface, closures, evidence), then what to beware of. **Warnings are never folded**: Master Title Plat checks, doubt about metals, withdrawals without an outline, the owner's own rules. A new warning goes into `lines` of `drawReport`.
- The tables are folded with their key figure in the heading (`fold`); the browser remembers which are open (`panels`, names starting `report-`).
- **Data health headline:** "The last sync did not finish" now only for a sync that stopped. A source that failed while the others were read is counted: "Data is up to date, but 1 source failed", with its name below.
- **Needs attention** on Data health holds what failed or asks for a decision. Known gaps and routine notes are folded below it. `ROUTINE` in `src/health.js` lists the sentences known as routine; a warning with any other sentence stays in view, so a new one is never hidden, and a changed wording comes back into view.
- Not started, from the same list of suggestions: notes behind an "i" on the other pages, a shorter menu, tighter tables, a list of the best ground.

### Ranked ground, 27 December 2026 (migrations 056 and 057)

Step 1 of five agreed with the owner for the Explorer (one view at a time, judged by eye on the map, no list or table). The next steps: 2 Recent staking (built, below), 3 Open ground and lands, 4 Geology with geophysics (needs GDAL: ask before installing), 5 Closed claims by company. The owner looks after each before the next starts. Activity and Falling open have since joined the Explorer (below).

- **Evidence** (`app.section_evidence`): bits of what lies within `evidence_km` (2) of each section, whatever the settings count, so that a change on the Rules page only ranks again (about 15 seconds) and never searches again. `judge` in `src/sync/targets.js` and `RANK` in `src/ranked.js` read them the same way.
- **Open ground** (`app.section_open`): the shape and acres of each section, `free` and `partly` (partly claimed). A claim shape is a true outline when it is at most 1.3 times the acres recorded (`claim_exact_ratio`): the two groups are far apart. True outlines are 96% of the lode claims of New Mexico, 43% of Utah, 11% of Wyoming and 0.1% of Nevada. One lode in a quarter section leaves about 87% of it, four 48%, eight nothing. A claim without a shape is spread over the sections named for it.
- **Closeness** (`app.section_close`) and **blocks** (`app.section_target`, `app.township_target`): see the glossary. The least room is applied in the browser, so it changes at once.
- **On the map**: up to four commodities; the strongest fills, stripes mark a second. Ground that is not open can be shown too, with white lines through it; it is never ranked and cannot be saved. The 40-acre cells are no longer coloured, since open ground is now cut exactly; they are used for outlining.
- **New claim beside a candidate**: the serial numbers on each cell are kept when it is saved (`claims_known`); any other one there raises an alert.
- **Time**: `npm run sync -- targets` takes about 8 minutes, with the lands of step 3.
- **Checked**: 24 of 25 known districts have two or three kinds of evidence, which 5% (gold, silver) or fewer of all sections have. The 25th, the Zuni Mountains, lies 9.5 km from its nearest mapped fluorite record: the point in the list is rough.
- **To know**: rock samples are mostly but not always in place (some are float, dumps or drill core). No open source of heavy mineral concentrates for the whole West answers programs; the setting works on the 434 held (Oregon 412, Earth MRI 18, New Mexico 4). The USGS concentrate file could be downloaded by hand in a browser and loaded later.

### Recent staking, 28 December 2026 (migration 058)

Step 2 of the five. The view "Recent staking" of the Explorer; the owner has still to look at it.

- **Groups** (`app.staking_group`, step `staking`, about 10 seconds): claims of one holder within 50 m of each other, worked out for 30, 90, 180 and 365 days each. Gaps of 400 m and 1,600 m gave almost the same groups. The holder is the company, else the claimant. Private people and claims without a listed holder are grouped by the stem of the claim name. A claim named on sections far apart joins what lies on them, so that every claim is in one group of a period.
- **Days** are BLM's entry dates, counted back from the last copy of the claims, not from today. BLM enters a claim two to three months after location.
- **An edit of a company** works out only the stakers it touches (under 2 seconds). Saving a name, note or website without a change of tier no longer touches the claims at all.
- **Websites** are typed by the owner on the Companies page; none is looked up. Only http and https addresses are taken.
- **On the map** (colours since changed, see "Recent staking in steps"): the eight busiest holders in view have a wide outline and a label on their three largest groups. Circles stand for groups up to zoom 8, the outlines from zoom 6, each claim from zoom 10. Notices are white dots, Plans black ones.
- **To know**: of the 12 months to 24 December 2026, 5,126 new claims in the 11 states have no known place; 4,702 of them are the Wyoming batch BLM entered without a location. 93 of the 332 Notices and Plans of that time have no shape either: the panel says so.
- **A group's id lasts until the next regroup.** A page left open across one draws its map anew at the next click and asks for a second click.
- An independent review found 14 faults, among them a zoom button that did nothing; all are mended.

### Open ground and lands, 28 December 2026 (migration 060)

Step 3 of the five. The view "Open ground and lands" of the Explorer; the owner has still to look at it. It takes the place of the view "Availability"; the figure itself stays in the reports.

- **Solid is likely open**, in the colour of its manager; pale is everything else. The open ground is that of Ranked ground (`app.section_open`), so the two views agree. "Only ground likely open" leaves out managers, named areas and withdrawals.
- **Below zoom 8** each township has the colour of whoever manages most of its open ground, stronger with the share that is open (`app.township_open`).
- **Named areas** (`app.named_area`): `land.designation` holds them cut into pieces, so they are joined per name, also where BLM and the Forest Service each hold a part. Acquired land is left out: it is no area of its own and keeps its stripes.
- **Worked out in the step `targets`** by `src/sync/lands.js`, from the same land and in the same transaction, and again after an edit on the Rules page.
- **To know**: BLM's land map names the reservations only. Parks, refuges, forests and bases have their manager but no name; other open maps would have to be loaded for those.
- An independent review found 10 faults, all real: names of areas lost behind township labels and in some tiles, closed areas missing on the opening map, gaps in the key. All are mended.

### Geophysics overlays, 28 December 2026

The first part of step 4 of the five. Rock units and faults, and the geochemistry, are built too (below). The owner wants pictures only for now: no value is read from them, and nothing is ranked by them.

- **Six pictures**, one at a time, in Geology and in Active claims and land managers (Layers, Geophysics), with a slider for their strength: magnetic; Bouguer gravity; isostatic gravity of Nevada only; and from the radiometric survey potassium, thorium and uranium. It lies over the land managers and under everything else. While one is on, the claims per township are left out where it lies, since they would hide it; while a candidate is outlined no picture is drawn, because the pale cells would take its colours.
- **Made by `npm run geophysics`**, by hand, not by the sync: it copies two files of the USGS (151 MB, checked against their checksums), the three radiometric grids (30 MB) and 24 pictures of the Nevada Bureau of Mines and Geology, and draws tiles into `data/geophysics`. That folder is in neither git nor the backup: on a new PC, run it again. Afterwards the app asks no outside server for them.
- **GDAL runs in Docker** (`ghcr.io/osgeo/gdal:alpine-small-3.13.1`, without a network), so nothing is installed in Windows.
- **Magnetic**: the USGS grid (cells of about 0.9 km) is coloured in the classes of the Nevada pictures (about 150 m), which lie over it inside Nevada, cut at the state line. Their positions agree to within a pixel, but not their level: Nevada reads about 27 nT lower (median; 21 to 64 along the border), so colours step there. The values are left as published and the note on the map says so. The script stops if Nevada changes its colours.
- **Gravity is not joined**: the USGS grid (cells of about 3 km) is Bouguer gravity, the Nevada pictures isostatic. They are different quantities.
- **The services in `docs/Services.docx`** (radiometrics, gravity, magnetics) are all on `mrdata.usgs.gov`, which did not answer on 28 December 2026. All three kinds now come from elsewhere; only isostatic gravity outside Nevada was not found.
- **Radiometric**: USGS Open-File Report 2005-1413, from `pubs.usgs.gov` (the NURE flights, begun in the 1970s). Cells of 2 km, flight lines mostly 5 km apart but 10 km in much of Washington, Oregon, Montana and northwest California, only the top 30 cm of ground. The files are compressed Geosoft grids, read by `src/geosoft.js`. The report names both a sphere and an ellipsoid for its projection: only the sphere puts the lakes (almost without potassium) in their places; the ellipsoid is 16 km off. About 1 percent of the eleven states has no value.
- **An independent review** found 12 faults, now mended; among them open ground hidden under the picture and copies deleted before new ones had arrived.
- **Next, if the owner wants them**: detailed USGS airborne surveys, lines often 200 m apart, magnetic and radiometric, as files on ScienceBase. For Nevada: northwestern Great Basin (`657e1d85d34e23d3533209f7`, 287 MB), eastern Great Basin (`68c990a3d4be0274ff4998e8`, pictures 92 and 890 MB), southeast Mojave, California and Nevada (`5e7be5eee4b01d50927301b3`, four grids, 62 MB). Mainly southwest Utah: Iron Axis-Pioche (`6a10be01b66b01302a3572e4`, 22 and 97 MB). More than 20 such blocks lie in the 11 states.

### Geology: rock units and faults, 28 December 2026

The second part of step 4.

- **The view "Geology"**: rock units in the colours of the USGS, their contacts from zoom 7 and symbols from zoom 10, active claims over them. The key lists only the units in view, youngest first. Stripes (a tick, on at first) show the ground likely open from zoom 8, with a dotted edge where it is partly claimed. Over a geophysics picture the units lose their colour and keep contacts and symbols.
- **Faults** are two ticks under Layers, Faults, in Geology and in Active claims and land managers. Those of the geologic maps are on at first in Geology: solid, dashed where the place is less sure, dotted under younger ground, heavier for thrust, reverse and detachment. The young faults (moved in the last 2.6 million years, with names) are off at first and drawn from zoom 6.
- **The report** has a part "Rock and faults": the share of the section per unit, with the name, symbol, age and description of the state's own map, the unit the map shows, and the faults within 1 km. It stands first in the Geology view and is folded in the others.
- **Rock units and faults**: step `rocks`, USGS Cooperative National Geologic Map (doi 10.5066/P146VGVM). In the West it is the published map of each state (mostly 1:500,000; Idaho 1:750,000, Arizona 1:1,000,000) under one list of units. 166,079 areas and 190,413 pieces of faults from 11 maps. A map is kept when most of its areas lie in a covered state. Read whole in about 8 minutes, and only when the USGS changed it.
- **Young faults**: step `young-faults`, USGS Quaternary Fault and Fold Database, 108,482 pieces, about half a minute. Its folds are left out.
- **Zoomed out** (below zoom 9) the map draws `geo.rock_far` and `geo.fault_far`, simplified copies made by the step. Slowest tile measured 0.4 s, most under 0.1 s.
- **No ranking reads any of it**; a test in `test/rocks.test.js` guards that.
- `USGS_Faults` on the owner's list was not loaded: it covers southern California only.
- **An independent review** found 13 faults: 12 are mended; the last (taking a state off the list stops the step) cannot happen from the app and was left.

### Geochemistry: samples as dots, 28 December 2026 (migrations 064 and 065)

The last part of step 4, built after step 5. With it all five steps are built.

- **On the map**: the USGS samples of the commodity picked. The shape is the kind (rock, soil, stream sediment), the colour the place among samples of the same kind and method: highest 5%, highest 10%, upper half, the rest. A tick for each kind, with what the Rules page makes of it. On at first in Geology; can be ticked in Ranked ground and in Active claims and land managers too (Layers, Geochemistry).
- **Upper half means the same as in Ranked ground**: a sample in which nothing was found stays below it. A test compares the two (`test/samples.test.js`). No ranking changed.
- **Zoomed out** (below zoom 10) only the highest 10%, one dot for several (`app.sample_far`), from step `sample-dots`: about two minutes, and at once when the samples have not changed. Much sampled ground therefore shows more dots.
- **The report** counts the samples of each kind and lists the eight strongest; a dot that was clicked goes first, with its value.
- **Crude methods**: 273,220 gold and 218,893 silver samples were measured by a method that sees only rich ones, and nothing was found. They have no place, but are drawn small and hollow and counted in the report: without them the few finds look common (all silver finds by such methods in stream sediment stand in the highest tenth).
- **Rare earths**: `ree_rank` is the average of three places, so only 6 to 7% reached 90. The dots use `ree_place`, the average placed again; it never crosses 50, so it agrees with the ranking.
- **Off the grid**: about 11,600 samples lie where no section is mapped. A click on such a dot still tells what it is.
- **An independent review** found these three and eight smaller faults, all mended.
- **For 27 minerals beyond the five followed** the places are kept but not the values, so the report gives the place only. To have the values, `src/sync/geochem.js` must store them and read the source again.
- "More analyses" (Earth MRI, New Mexico, Oregon) moved to the same group; they keep their own squares and scale. The view "Geochemistry, by township" became the layer "Township figures" later that day.

### Activity and Falling open join the Explorer, 28 December 2026

Asked for by the owner once the five steps were built. The two pages are gone from the app; git history has them (up to commit `800bb72`).

- **Falling open is a view of its own** (`public/falling.js`): "Closed lately" (90 days, 12 months or all stored, a bar per month) or "Payment overdue, may lapse". Closed ground is blue (green until 30 December 2026) where no active claim lies on it now, yellow where claims lie on part, grey where it is claimed again. Below zoom 9 (closed) or 10 (overdue) each township has one colour, from `GET /api/explorer/falling`; a click zooms in. From there closed claims are drawn as ground: BLM maps many claims on the same quarter sections, so the tile layer `falling-ground` holds each shape once. Stripes show what is likely open: no active claim is not the same as open.
- **The report** has a part "Falling open", first in this view and folded in the others: closed and overdue claims of the section, with a button that outlines a candidate on the ground of a closed one.
- **Recent staking gained** (changed the day after, see "Recent staking in steps") "Located in one year" (1980 to this year, a bar per year, claims still active only) and "Only some claims": one company or claimant, claim type, group of holders. In one year there are no group outlines: a dot per holder and township to zoom 10, then the claims. The filters are not remembered between sessions, so nothing stays hidden unseen. Falling open has the claim type, and the group of holders for overdue claims only.
- **A claim counts under its lead holder** everywhere now. The Activity page also counted it for a second holder; on 28 December no claim of the last 12 months had a second company, but seven claimants without a company held 185 of them only beside a leader. Under a chosen company or claimant the panel says how many of its claims are shown under others, and whose.
- **Dropped at the owner's choice**: the report per township, the lists of the 20 top townships and the list ranked by evidence. The filter by state went with them: the map shows the state.
- **Covered states only**: the tiles hold every active claim, but the year located and the overdue day only for the states in the settings, so that the map agrees with the counts. The day is part of the tiles' version, as a payment falls due overnight.
- **An independent review** found 14 faults, among them colours of a former choice left on the townships and a report opened on the wrong section; all are mended.
- **Old links and bookmarks** to `/activity.html` and `/falling-open.html` open the matching view with the same choices, except the state. Alerts and Companies link to the views directly.

### Closed claims by company, 28 December 2026

Step 5 of the five.

- **The view**: quarter sections from zoom 9 and townships further out, coloured by when the last claim there closed (up to 5, 10, 20 years ago, and older). A slider picks 5, 10, 20 years or since 1976. The eight largest holders in view have an outline and a name; the list in the panel leads to them. Stripes show the ground likely open. Ground whose holder BLM hides or does not name is behind a tick, off at first.
- **The report** has a part "Who held it before": each holder of the section, with its claims, claim names, the last closing, company page and website. First in this view, folded in the others.
- **Source**: the Nevada Division of Minerals' public copy of BLM's records (`claims_historic` in `meta.source`), layer of 31 March 2025, 5,309,388 rows, one for each section a claim touches. It credits BLM and states no licence and no restriction; the content is BLM's own records. Step `past-claims` reads it once, in about 10 minutes. Its list of ids is too long for one reply, so pages are asked for by id range.
- **The ground**: step `past-ground`, about 4 minutes, after every sync of the claims: those records, BLM's closings since December 2025 (`claims.closed_claim`), less what is active. A later listing's holder counts before that of March 2025. As run on 28 December 2026: 3,705,589 closed claims, 2,490,020 with a holder named, 46,076 outlines of five claims or more.
- **Which claims are active is never read from here.** Claims in neither list of BLM that a claim listing still has count as active and are left out.
- **State lines**: the grids of two states can hold the same section number kilometres apart. The section in the state of the BLM office counts, then the one at the record's point.
- **Not placed**: about 2% of the claims, mostly South Dakota (outside the 11 states) and sections the grid lacks.
- **Names**: old names (Newmont Mining Corp, Homestake) join a company only when the Companies page has a claimant spelled so. There is no way yet to tag a name that holds no active claim.
- **Size**: about 1.4 GB more in the database, and in each daily backup before compression.
- **An independent review** confirmed 11 defects, all mended; tests in `test/past-claims.test.js`.

### What the app says about ground, 28 December 2026

Step 1 of the design critique the owner asked for: six places where a screen could make ground look safer than the app knew.

- **Withdrawals without an outline** (111 that close land or may) are in no figure and on no map. Where one names the section, the answer in the report is no longer green, and it says so. The warning now follows the ground into the outline, the candidate page, its card and its files (`src/unmapped.js`).
- **Fluorite** counts as a metal with a doubt: a withdrawal without an outline that spares metals is told for it too, and the answer is not green where half the open ground or more hangs on that doubt.
- **The evidence of a candidate is that of its best section.** Before, kinds found near different sections were added up, so the page could say 2 of 3 where the outline said 1.
- **The alert "Ground likely open"** is now "Claims closed, none active there now". It only ever looked at claims, not at the land.
- **"Check before staking"** is drawn from zoom 10 (it was 5): further out its brown stripes passed for strong evidence. Its key also stands under the view while it is drawn.
- **The dotted edge of partly claimed ground** in Ranked ground starts at zoom 10, with the ground itself.

### From a report to a candidate, 28 December 2026

Step 2 of the critique. The owner agreed: the outline starts from the report, the panel button stays in a fixed place under View, and the evidence stays faintly visible while outlining.

- **"Outline a candidate here"** in the report of a section loads its township, picks its free cells and fills in a name. The panel button does the same while a report is open and in view, else it starts at the middle of the map. After Cancel or a save the report comes back, if its section is still in view.
- **While outlining**, the evidence of the commodity shows below the cells from any view, also where a block has little room. So free cells have no tint, and no state of a cell is orange or brown (`STATES` in `public/outline.js`). A click on a cell tells its evidence.
- **The map keeps its place** between pages while the browser tab is open. Links that ask for a view or a commodity without a place still show the whole West.
- **Find a township or section** by name (`src/find-place.js`): "T33N R53E", "Section 21, T33N R53E, NV". The same name lies in several states and meridians, so all are listed, nearest to the map first.
- **Links from a candidate and from its alert** open the Explorer in its commodity.
- **Sections without a number** (one township of Utah, and a few blocks): a withdrawal without an outline that names sections not on record there is told for them too.

### A simpler panel, 28 December 2026

Step 3 of the critique. The owner chose: geochemistry by township moves to the layers; Ranked ground, Recent staking and Falling open first in the list of views; layers a view does not draw are hidden; only the main setting and the key of a view show, the rest is folded.

- **Every view has the same order**: main setting, key, stripes over open ground (Falling open, Recent staking, Geology, Closed claims; each has its own tick since 29 December), "More settings", lists of what is in view. The fold says what in it is not as usual (`drawMore`).
- **View stands above Commodity.** Where the view is about claims, "claims: any mineral" stands beside Commodity, since BLM does not record the mineral.
- **"Nothing coloured" is now "Active claims and land managers"**, which is what it shows.
- **Township figures** is a layer of the Geochemistry group, for Geology and for Active claims and land managers only. It takes the ground for itself: in Geology the rock units keep contacts and symbols only. A geophysics picture goes before it.
- **Layers**: `isLeftOut` says what a view never draws, `isUnder` also what gives way for now. Only layers a view can draw are listed, and "2 of 3 on" counts what is really drawn. Which layers a view offers: see "Layers that belong to the view" below.

### One meaning for each colour and stripe, 28 December 2026

Step 4 of the critique. The list of signs stands at the top of `public/colours.js`, which holds every colour the map shares; the layers, the keys and `app.css` (as `--map-claim` ...) take them from there. `test/colours.test.js` fails if one is typed again elsewhere.

- **Dark stripes mean likely open, and nothing else.** Broken stripes, with a dotted edge from zoom 10: partly claimed. In Ranked ground, evidence on ground that is not open now has white lines through it.
- **Falling open and Closed claims stripe only the closed ground that is likely open**, from zoom 10 (tile layers `falling-open` and `past-open`, cut in the database when a tile is asked for: 0.3 seconds as a rule, about 1 at most). Overdue claims have no stripes: their ground is still claimed. Geology keeps stripes over all open ground.
- **Red ground is closed, red words are a warning.** So the township and section lines are grey, the newest claims orange (red again in Recent staking since 29 December) and closeness to recent claims plum. In both views by age, orange is the newest and blue or purple the oldest. The red of samples, analyses, young faults and geophysics stays, as on printed maps.
- **One set of colours for who manages the land** (`MANAGERS` in `public/lands.js`): pale says only who manages it, solid says likely open. In a report, only the part of the surface that is not open is in red.
- **Keys are drawn on the colour of the map's paper**, so they match the map in the dark theme.

### The report, the menu and the other pages, 28 December 2026

Step 5 of the critique, the last one. The choices are those the critique proposed; the owner did not answer them one by one.

- **Every report has the same order**: the answer, the facts behind it, what to beware of, then what the view or the click is about (`ofView` in `drawReport`), then the rest, folded. Before, five views put their own part above the answer.
- **One figure for room in a report**: that of the block, in the answer. Likely open gives acres only, and says what a block is. The evidence stands in the answer; it is a fact of its own only for a mineral that is not staked.
- **Menu**: Explorer, Alerts, Candidates, Companies, Commodities, then apart at the right Rules and Data health. `test/pages.test.js` checks that every page has the same.
- **Alerts** has the head of the other pages. Dismissing all is a quiet button below the list, and asks first.
- **Companies**: a company opens with its facts; the form to check, change or delete it is folded, and opens by itself from the Explorer's link to add a website.
- **Commodities**: the columns of 1 and 2 weeks, for daily prices, show only when a daily price is loaded (the owner keeps to monthly ones). Order: prices, commodities followed, add one, then yearly prices and how ground is ranked, both folded.
- **Rules** opens with what is left for the owner to decide. The long lists are folded, and each says how many of its layers have a setting of the owner.
- **An independent review** confirmed 4 small defects, all mended. A message that something could not be read stays in sight: above the answer in a report, beside the button in Alerts, and by opening the fold in Commodities.

### Recent staking in steps, 29 December 2026

The owner's own idea, refined together.

- **Entered by BLM**: a step of 1, 3, 6 or 12 months, and six colours from red (the newest step) to blue; the sixth is all that is older, pale, and can be hidden under More settings. A month is 30 days and 12 months 365, so the newest step is exactly the groups of `app.staking_group`. The outlines, the names and "Busiest in view" are of that newest step only: over more time the largest old holders would always lead.
- **Located on the ground**: 1, 3, 5 or 10 years up to the year of the slider, a colour per quarter, year, year or two years. No group outlines.
- **Zoomed out**, a dot per township and step (`/api/explorer/entered`, `/api/explorer/located`), the small ones on top so that they show as rings. From zoom 10 the claims: their tiles hold the days they were entered and located, for the covered states only.
- **BLM loaded its older records in January 2021**, so an entry date before that says no more than "older". With 12 months a step that still falls beyond the fifth colour.
- **Red** is the newest claims in this view only, by the owner's choice, so no closure is drawn there. Falling open and Closed claims keep orange.
- **On one database worker**: two of these counts at once filled the memory Docker lets workers share ("No space left on device"). They take 1 to 3 seconds.
- **An independent review** confirmed 8 faults, mostly notes that no longer matched the map and older colours covering newer ones; all are mended.

### Layers that belong to the view, 29 December 2026

The owner's wish: a view offers only the layers, lists and options that go with what it shows.

- **The table is `OFFERS` in `public/views.js`.** In every view: active claims, candidates, townships and sections, background. Ranked ground: mineral records, deposits, samples, closures, plat check. Recent staking and Closed claims: records and deposits. Falling open: records, deposits, closures, plat check. Open ground and lands: managers, designations, withdrawals of both kinds, plat check, mineral ownership, private land over federal minerals. Geology: faults, geochemistry, geophysics, records, deposits, reports, state survey layers. **Active claims and land managers offers every layer**, for a mix of one's own. The commodity stays in every view; in the views of claims it is there for the mineral records.
- **A new layer** goes into `GROUPS` (explorer.js), a tick box (explorer.html) and at least one view of `OFFERS`; `test/pages.test.js` checks it.
- **Ticks are kept per view** (`state.ticks`), as are the stripes and the geophysics picture; candidates, grid and background are ticked for all views at once. What the browser kept from before is the start of each view.
- **Stripes over ground likely open** can be ticked in Recent staking too, to see what is open beside new claims. Off at first: they cover much of Nevada.
- **Areas set apart** in Ranked ground and Falling open are edges and names only, off at first: a fill would hide the ranks.
- **Mineral ownership takes the ground** where ticked: in Open ground and lands the open ground is then striped and the managers are left out, also in the states where ownership is not mapped (the key says so); it takes the place of the shares of private land over federal minerals from zoom 8.
- **While a candidate is outlined** the withdrawals and the plat check are listed in every view. Areas set apart are not drawn: the cells themselves show what is closed.

### A click takes the quarter section, 29 December 2026

The owner's wish: the data divides ground by quarter section, the click took the section.

- **From zoom 11 a click reports on the quarter section** (160 acres), with a button to the whole section and back. Further out, and for a claim or a section found by name, it is the section. `GET /api/explorer/place?part=quarter`; `src/quarters.js`.
- **Why not 40 acres**: of 587,766 active claims with a shape about 80% are drawn as the quarter sections they touch. At most about a fifth (a tenth in Nevada) have an outline of their own or quarter-quarters. The 40-acre cells stay in "Outline a candidate".
- **The cut** runs from the middle of each side to the middle of the side opposite, as BLM's own quarter sections do: of 26,884 claims on one quarter half differ by less than 0.01% and 97% by less than 5%. The halved extent used for placed and closed claims is a little less close (median 0.15%).
- **91% of the sections** are regular enough (sides of 1,400 to 1,850 m, four straight sides). Of the others the report says that they have no regular quarters, and takes them whole.
- **Of the quarter**: claims, surface, closures, plat checks, mineral ownership, rock, faults, claims falling open, open acres. Partly claimed ground is reckoned again from the claims of that quarter; the four quarters add up to the section. **Of the whole section still**: evidence and closeness, distances to records, deposits and samples, who held it before, the shares under "Likely open". The report says so. Federal land without mapped minerals is reckoned of the quarter, since it decides the answer.
- **"Outline a candidate here"** begins with the open cells of the quarter.
- **Over the line**: a shape counts on a quarter from 5% of the quarter, or of its own ground in the section where that is less, or where it is wider than 40 m or lies under the point clicked. 5% alone hid 5 acres of a wilderness. The report always says how many more claims the rest of the section has.

### Safer answers, 29 December 2026

Step 1 of the recommendations after the whole app was tried as a user would (29 December 2026).

- **Green only where a full claim fits.** The answer in the report was green on any open ground whose block had room, also on a section 99.9% private with 0.7 acres open. It is now green only where at least 20.66 acres of the ground clicked are under no claim, and that is at least as much as claims leave over. Otherwise amber: "too little open ground for a full claim" or "partly claimed" (`openGround` in `public/answer.js`). Of the 99,247 gold sections with ranked free ground, 2,512 have less than a claim's worth open and 2,159 are mostly what claims leave.
- **Room of the ground clicked first, then of its block.** The report gave only that of the block, which can run over many sections.
- **"Claimed again" is now "Active claims on the same quarter section".** The test only compares shapes, and most claims are drawn as their whole quarter section: of such ground only about 24% was claimed after the closing. "Outline a candidate" is offered there too where likely open ground is left (`open` in `fallingAt`).
- **Evidence is told out of what there can be.** No gold deposit is on the USGS list, so gold reads "2 of 2 possible kinds of evidence". How many there can be is read from the data and the settings of the Rules page (`possibleEvidence` in `src/ranked.js`), in the report, the keys, the outline and the candidates.
- The colours of the map and the two rankings did not change. A section with too little open ground is still drawn where its block has room.

### Evidence near new staking, and the whole block, 29 December 2026

Step 2 of the same recommendations. The owner agreed to both, knowing that the filter brings evidence and recent claims onto one map.

- **"Only near new claims"** (Ranked ground, ranked by evidence): touching, or up to 1, 2.5 or 5 km from claims entered in the last 30, 90, 180 days or 12 months. Off by default. It **only hides ground**: rank, colour and room (of the whole block) stay as they are, so the two rankings are still not mixed. The new claims are drawn with it. For gold, 90 days and 1 km leave 4,475 of the 97,896 sections drawn. It does not go together with "Also ground that is not open", whose closeness is not worked out, and it plays no part while a candidate is outlined.
- **How**: zoomed in, the tiles of `section-target` carry `d30` to `d365` (the ring of `app.section_close`); zoomed out, `GET /api/explorer/near` names the townships and the page keeps the answer for two minutes. No migration and no new sync step. `MAKE` in `src/tiles.js` is part of the tile address: raise it when what tiles hold changes, or a browser keeps the old ones.
- **The periods count back from the last copy of the claims** (`app.close_state`; see Wording, colours and folding), and the claims drawn with it do too (before, they counted from today, so the two drifted apart until the next sync).
- **"Take the whole block"** in the outline adds the cells of the block the chosen section lies in: `GET /api/explorer/block`, the roomier of its two blocks as in the report. A cell belongs to it with a quarter or more of its ground on the block. Checked on 89 gold blocks: the cells had room for 4,567 claims where the free blocks say 4,547, and 922 where the partly claimed ones say 890. The list of sections follows the cell last clicked.
- **A link from the Commodities page** turns the filter off, since its number counts all evidence.
- Known, from before: one township (NV210470N0450E0) has sections but no outline of its own, so zoomed out it has no colour.

### Alerts that help to choose, and closeness on the cards, 29 December 2026 (the alerts part is now in the Activity page)

Step 3 of the same recommendations.

- **What the ground is worth**, under each alert, worked out when the page is read, since it changes after the alert was raised (`GET /api/alerts/ground?ids=`, 40 at a time, about a second). Of new claims, and of a new Notice or Plan: how many sections have likely open ground within 1 km, and the best evidence there per commodity, only of blocks with room for `target_min_claims` (20), as the map draws them. It says where that is beside claims (partly claimed), and names the township where it is not beside most of the claims. Each commodity links to the report of that ground, with the evidence map narrowed to ground near those claims.
- **Of closed claims**: each is named (five at most), with the acres likely open where BLM maps it, or what covers it (one of the first three lies on military land), and links to its own ground instead of the middle of the township. BLM's closed claims are mostly not in `claims.claim`, so the link goes by place (`?place=lon,lat`), not by serial number.
- **No news twice**: a staking burst whose every claim is in the alerts of one tracked company is shown as part of that company's alert, counted once, and dismissed and brought back with it. 32 alerts became 30.
- **`app.alert_claim`** (migration 066) holds the claims each alert was about, as it was raised. The first version worked them out again from the memory of the runs; the review showed how that goes wrong when a name is linked to a company later, a company is replaced or deleted, or BLM adds a claim of the same day.
- **A link sets its settings for that visit only** (`underLink` in `public/explorer.js`): the period, the room and the like of the owner are kept, until they are changed on the map. Before, an alert's link left the period at 12 months. The commodity of a link is still remembered.
- **Candidate cards** show the nearest claim of the last 12 months, beside the evidence and never mixed with it. The table says "of 2" where a commodity has only two possible kinds of evidence, as the cards do.

### Search, 29 December 2026

Step 4 of the same recommendations. One box, one request (`GET /api/explorer/find?q=&lon=&lat=`, `src/find.js`), one list with the best answer first; Enter opens the first and says what it was, with a button back to the rest.

- **Names**: towns and other places, mining districts, mines, companies by name or ticker, claimants and claims. A name found whole comes before one that begins that way, and that before one with a word that does; of equals a town, company, district, mine, other place, claimant, claim, and then the nearest to the middle of the map. So "Goldfield" is the town in Nevada, no longer a claim in Alaska. "Goldfield, Nevada" keeps to the state.
- **Place names** are the USGS's official ones (GNIS, public domain; owner, 29 December 2026): `geo.place_name`, 281,534 names, step `place-names`, read once, for the search box only. Counties, town limits, canals and levees are left out. GNIS gives no size of a town, so a hamlet can come before a company of the same name (Hecla in Arizona before Hecla Mining): the note after Enter has the button to the rest.
- **Mines** are the records the app has; one that repeats another leads to that one, and says under which other name it was found.
- **A company or claimant** opens Recent staking with only its claims, and a link to its profile. A company is also found by a claimant name linked to it (Kennecott Exploration is Rio Tinto) and by ticker, one letter too. The active claims are counted as on the Companies page; where fewer can be drawn as its own (another holder is listed first, no known place, outside the covered states), the note says how many.
- **Ways of writing** that were refused before: `NV 101302901`, a bare or a legacy number, `40°42'N 116°06'W` and other coordinates (`public/coordinates.js`), "NE quarter of section 21, T33N R53E" as the report writes it, `NE¼`, `SW NE`, halves and lots, the written forms of the meridians, a county, and the range before the township. A quarter opens the report on that quarter; a half, a lot or a quarter of a quarter opens what lies around it and says so. Two bare numbers are coordinates only in the West: 7-14 is a claim.
- **Closed claims** are found too, by name or number. Before, one BLM lists as closed was said not to exist. A claim name is compared without its spaces and signs: BWM 121 is BWM-121.
- Names are compared by `app.search_key` (migrations 067 and 068): no capitals, accents or points, Mt. is Mount, St. is Saint, Mtns. is Mountains. The extension `pg_trgm` keeps it quick.

### Wording, colours and folding, 29 December 2026

The last step of the plan agreed after the evaluation of 28 December 2026.

- **Private land over federal minerals is a tick, no longer a view** (owner, 29 December 2026): in Open ground and lands, and in the view of every layer. It works as mineral ownership does there: the open ground turns to stripes above it and the managers are left out; zoomed out its shares take the place of those of the open ground. It lies under closures and stripes. In Nevada, Arizona, California and Idaho it is worked out from land patents (next section).
- **New claims count back from the last copy of the claims everywhere** (`CLAIMS_DAY` in `src/claims-day.js`): Recent staking, closeness, Companies, the score of staking and the check of the copy. Before, closeness counted from the day of its run and Companies from today, so one company could show two counts. `app.close_state` (migration 069) holds the day of the stored closeness. Payments due and closed claims still go by today.
- **One count of ranked ground** (`rankedGround` in `src/ranked.js`): the Commodities page and the Explorer count the sections the map draws, in a block with room for the least number of claims (gold 97,896; before 109,427, with blocks too small to be drawn).
- **No zoom levels in the notes.** A layer that starts closer in says "Zoom in to see them" until it is drawn: an element with `data-from` in the panel, or `closer(zoom)` in `public/explorer.js`.
- **Township names** come from the tile layer `township-names`: once in the middle of the township, closer in at two, four and nine section corners. Drawn from the shapes, every tile repeated them.
- **Colours:** the ground of Falling open is stronger, so its green is not lost on a forest, and the dot of a Notice has a light ring in the dark theme.
- **Folded or gone:** the sources and the recent syncs of Data health (the fold says how many failed or are overdue), and the "to check" tag in the list of companies, which all 209 had; the filter now gives their number. Needs attention says first what a failure means and then what the program said.
- **Rules** lists the withdrawal types not yet checked under "For you to decide" (69; 27 more are closed for good by law).
- **An independent review** found 11 faults; all are mended.

### Federal minerals in Nevada, Arizona, California and Idaho, 29 December 2026

No state-wide layer of mineral ownership is public for these four, so the app works it out from land patents (owner: "Add them"). Steps `minerals-nv`, `minerals-az`, `minerals-ca`, `minerals-id`, migration 070, `src/sync/mineral-patents.js`; under a minute together, read again after 30 days.

- **What was kept:** BLM's status records, one row per patent and section, field `US_RIGHTS`. Nevada from the Nevada Division of Minerals, the others from a third party's copy ("as is", BLM to be cited; the addresses are in `meta.source`). If a copy disappears, the sync fails and the stored rows stay.
- **The shape:** BLM's map of land cases (`Land_Tenure_Case`), joined on the serial number without spaces. `MOD()` in a query is refused there.
- **What is taken:** patents only, all minerals kept, stock-raising homesteads (251104, claimable by 43 USC 299) and private Taylor Act exchanges (222001, 43 CFR 3811.2-9). Other deeds can mean minerals the government bought, which are leased. Small tracts, Recreation and Public Purposes and FLPMA sales and exchanges stay closed unless a land-use plan reopens them (43 CFR 3809.2(a)). The rules were read in summary: **a landman should confirm them**.
- **Undetermined**, so never counted as federal: ground where BLM has a sale of minerals on record (SOLD), a reservation called complex (COMPLEX), and outlines BLM placed only roughly (ROUGH, 7 to 14 at the start of `QLTY`).
- **Checked on every such patent of CO, MT, NM, UT and WY** against BLM's own layers: of 57,768 homesteads 98.2% lie on federal hardrock minerals for nine tenths or more, of 733 exchanges 92.8%. Of the roughly placed ones only 28% did, hence ROUGH. It finds about 90% of the private land over federal minerals the app knows in CO, NM, UT and WY. Both probably go back to the same BLM records: agreement, not proof of title.
- **What it gives:** 4.47 million acres of private land over federal minerals (AZ 1.40, CA 1.52, ID 1.16, NV 0.39), so 31.8 million in the 11 states. The seven mapped states did not change.
- **Guards:** the sync stops when the patents or the sales of minerals fall by more than the setting allows (`land.mineral_load.patents`, `.sales`): without the sales, sold ground would read as federal again.
- **An independent review** found 10 faults, all mended; the worst: a neighbour's patent reaching over by a hair made a cell read "none" instead of "not known".
- **It only proves where the minerals are federal.** Elsewhere in these states a section has no row in `app.cell_minerals`, `unshown_share` is null, and the app says "not known", never "none". `PATENT_STATES` in `src/sync/mineral-estate.js` names the states.
- **California's private land** is on no surface map (UND, counted as closed). Over such a patent it now counts as private, so its cells can be picked for a candidate as elsewhere; the rest stays closed.

### Only the strongest evidence, 29 December 2026

The owner's choice from the usability review of the same day.

- **A tick under More settings of Ranked ground**, off at first, kept in the browser. It leaves only ground with the most kinds a commodity can have (`possible`): gold 32,707 sections of 97,896, copper 1,619, silver 1,542, rare earths 137, fluorite 56. It only hides: rank, colour and room stay.
- It goes with "Only near new claims", the room and "Also ground that is not open"; not with "Also ground with carried samples alone", which it switches off while ticked.
- The note gives the number of sections, but not where the room was changed without "Only near new claims": those counts are of the usual room. `ranks` in `rankedGround` and `/api/explorer/near` holds the sections per number of kinds.
- A link to Ranked ground from Alerts or Commodities turns it off for that visit, since what it points at can have fewer kinds.

### The best blocks in view, 30 December 2026

The owner's go ("Build the list"), from the same review. It replaces, for Ranked ground by evidence, the decision of 27 December that ranked ground is shown by colour only, with no list.

- **A list in the panel of Ranked ground, below More settings**, of up to 20 blocks in view for the commodity picked (`public/best.js`, `readBest` in `src/ranked.js`, `/api/explorer/best`). Order: most kinds of evidence, then ground under no claim before partly claimed, then room. The distance to claims entered in the period chosen stands beside each and orders nothing, so the two rankings stay apart. Not shown under Closeness.
- It follows the room, "Only near new claims", "Only the strongest evidence" and carried samples. A block is told whole although part of it is out of view, and opens at a section in view: the nearest to new claims that has room for a claim, then the one with most open ground.
- A click brings the map to the block and opens the report. The list stays as it was until the map is moved by hand; "Back to the map of this list" returns.
- **Any commodity that is ranked has it**, also one added later: nothing names a commodity. Tested with tungsten added and potash, which is leased and has none.
- Two blocks of a township alike in rank, part and room are told apart by `app.section_link`. 200 listed blocks of the five commodities agreed with `readBlock` in sections and room, except where that shows the other, roomier part of the section.
- `townshipName` moved to `src/township-name.js`: `src/ranked.js` needs it and `src/tiles.js` loads that file.

### Pieces without section lines are ranked by squares, 30 December 2026

The owner's choice ("Cut them up") when the list of best blocks put a piece of 20,479 acres in California first.

- **Why.** BLM's grid has 1,363 pieces of more than 1,500 acres, most of them in California and many offshore; the largest unsurveyed ones are a whole township (`FRSTDIVTYP` UP, "Unsurveyed Protracted"). BLM's live service has nothing finer. Evidence within 2 km of one end counted for all of it.
- **What.** `app.cut_sections()` cuts them into squares of about a mile (`app.section_square`, migration 071); step `targets` calls it first. `app.ranked_section` is the sections and the squares; `app.ranked_id(section, shape)` finds the square of a cell. Evidence, open ground, closeness and blocks are kept by square under `section_id` ('...UP000#4').
- **What stays.** `land.section` is as BLM has it. Claims without a shape, 40-acre cells, candidates, minerals and the scores of land keep to the whole piece. A claim placed on such a piece takes its share of every square.
- **In the app.** A click reports on the square and says that it is the app's own, not a legal section; the outline, the list of blocks and the candidate cards name it "square 4".
- A new query that reads the ranking by section must join `app.ranked_section`, not `land.section`: a join to the latter silently leaves the squares out.
- Do not copy the database with `CREATE DATABASE ... TEMPLATE nvr STRATEGY FILE_COPY`: it crashed the server on 30 December 2026 (it recovered, nothing lost). `npm run restore` makes a copy safely.

### The whole block from the report, 30 December 2026

The owner's choice ("Offer the whole block in the report"), third of the list from the usability review.

- **A second button under "Outline a candidate here"**: "Outline the whole block, room for about 145 claims". It opens the outline with the cells of the block picked. It is there only where the ground is ranked for the commodity and its block has more room than the ground clicked.
- It takes the block the report speaks of: `/api/explorer/block` has `part` (`free` or `partly`), since a quarter can lie in another block than the roomiest of its section.
- **The name follows what is picked** (`nameOf` in `public/outline.js`): "T10N R5E square 12 SW", "T10N R5E sec. 1 and square 12", or beyond three sections "T10N R5E square 12 and 6 more". A name typed by hand stays; emptied, it follows again. An outline on a closed claim keeps the claim's name, and a saved candidate its own.

### Back to usual settings, 30 December 2026

The owner's choice, sixth of the list from the usability review: an old setting should not hide ground unnoticed.

- **Under the commodity, only while something in the view is not as usual**: a line that names what ("Not as usual: only ground within 1 km of new claims; room for 300 or more; Withdrawals that close land off") and the button "Back to usual settings". More than three layer settings are given as a number. Neither shows while a candidate is outlined.
- **It puts back the view on the map**: its settings, its layer ticks, its geophysics picture, and what every view shares (candidates, grid, background, the colour of the claims). The commodity, the view, the place on the map and the folding of the panel stay. A setting that two views share, such as the period of Ranked ground and Recent staking, is put back for both. There is no undo.
- It also clears the owner's kept setting where a link from Alerts had set another for the visit; otherwise the old one would return with the next visit.
- What is usual, and which view has which setting, is in `USUAL` and `SETTINGS` of `public/views.js`. **A new setting goes in both, and in `changes` or `foldedChanges` of `public/explorer.js`**, or the button will not know it.

### The signs cleared up, 30 December 2026

The owner's choice, fifth of the list from the usability review.

- **Falling open has no green any more.** Ground without an active claim is a clear blue (`#0091b3`), as the forests of the background map are green. Purple and red are closures, and orange is evidence, so those were out. By measure it stands further from the forest and from the yellow than the green did, also for red-green colour blindness; it is nearer than the green was to the grey and to the dots of mineral records, which keep their white ring.
- **One entry for "May not be open: check the Master Title Plat"** (`#check-key`), not two in Open ground and lands. Areas set apart that need the check now have the dashed gold edge of the gold stripes (layer `lands-check`), and the entry shows whichever of the two signs is on the map. The tag of a candidate and the note of an outline say "may not be open" too.
- **The Geochemistry line of the report** reads "township figure 52 of 100, not evidence".
- Left as they are: orange and blue mean other things in Ranked ground than in Recent staking, whose colours are the owner's choice.

### The Activity page, 31 December 2026 (migration 072)

The owner asked for a tracker in place of the Alerts page: a table to read at a glance, by date, filed instead of dismissed.

- **Rows** (`app.activity`): a staking; the claims closed in one township on one day, where under 10% of their ground has an active claim; a Notice or Plan new to BLM's list, or gone from it. The date is BLM's: when it entered the claims or the case, or closed the claims.
- **A staking** is the touching claims (50 m) of one holder that BLM entered within `activity_join_days` (7) of the **first** one. BLM keys a block over several days: Manhattan Gulch's 871 claims, staked on 2 to 4 September, were entered on 9 days in several townships, 21 rows by day and township and 4 by this rule. Where no holder is named, the name of the claims without its number stands in, as in Recent staking. Claims without any shape go together by township; one with no shape, name or place stays a row of its own.
- **Worked out again on each run**, for rows up to `activity_follow_days` (365) old, since a holder is named weeks later. A row keeps its number, and so whether it is filed: the new group takes the row that held most of its claims (`matchRows`). A claim that closes stays in its row: the steps before place active claims only, so `app.activity_claim` keeps its township, and its placement where BLM gives no shape.
- **Filed** is worked out when read: `filed` is null (by date), true (by the owner) or false (brought back after its time). A filed row that gains claims comes back, unless its date is past; rows that join stay filed only when the owner filed each of them; one that only gets a name, or arrives filed, stays filed and the top of the page says so (`late_at`).
- **New** is counted from the last visit (`app.activity_state`); opening the page again within the hour is the same visit, so its marks stay.
- **Commodities**: stated, from BLM's case, or nearby, with at least two kinds of evidence on likely open ground within 1 km, stored at each sync for the filter. The row unfolds to the ground as it is now.
- **History**: the first run goes back 90 days and a week, and a week before the oldest claims of the old alerts where that is further (20 August 2026 on the owner's data). Claims that had closed by then are missing from stakings.
- **Closed claims**: the former holder is the one last listed when the claim was active, or else BLM's records of March 2025. A last listing that hides the name wins over those records.
- **Alerts about candidates** stay above the table until the owner files them.
- **During a sync** File and Bring back answer at once that a sync is working on the page (409), since the step holds the rows for about a minute.
- **Checked** by a second working-out of every staking and closing from the base tables: the same rows. The review's findings are fixed and tested (`test/activity-page.test.js`).
- Routes: `GET /api/activity`, `/api/activity.csv`, `/api/activity/count`, `/api/activity/:id`; `POST /api/activity/look`, `/api/activity/:id/file` and `/restore`, the same under `/api/activity/candidates/:id`. `/alerts.html` leads here; `/activity.html` no longer leads to Recent staking.
- The step follows `targets` too, for the commodities nearby.

### Simpler pages without losing information, from 31 December 2026

The owner asked for the other pages to be simplified as the Activity page was, "without losing any information", and agreed to this order. Step 1 was shown first; the owner then asked for steps 2 to 5 together. All five are built.

- **Rules of the work:** one line per item, a click for its detail; the number shown always in sight; what repeats said once; warnings and doubts never hidden. Before a page is changed, everything it shows is listed, and each item looked for again afterwards.
- **Step 1, the ground report: built.** The answer has three labelled lines, Evidence, Open ground and Room, as text and warnings apart (`rankedAnswer`): a second commodity says "The same as for gold." where its ground or room is equal, but keeps its own warnings; a withdrawal that may close the ground stays the first line; a No on open ground gives that reason first. Active claims are one line per holder, unfolding to every claim (`public/holders.js`); a claim shared with a private person counts under the company, which says how many are shared; claims of two companies together are a line of the two; up to 5 claims stay a list. The folded heading tells its doubts too: an inferred holder says so, and private people are named but never counted, since BLM hides how many they are. Lists that stopped short (who held it before, withdrawal cases that close nothing, claims falling open, the claims of a staker) now hold everything behind "Show all" or a fold.
- `public/rows.js` holds the row that unfolds and the list that starts short, shared by the pages.
- **Found on the way:** a quarter section counted claims of the next quarters that only touch it as overdue or closed lately (45 where 4 lie on it, NE of sec. 10, T2S R39E, Nevada): it now needs the same 25 square metres as everywhere. Data health did not finish drawing while the sync that Windows started had failed.
- **Step 2, the Explorer's panel: built.** Best blocks are one line per block, all 20, under a heading for each run of equal evidence (`public/best.js`); the Master Title Plat warning stands under the colours; Falling open has its counts beside the colours; what is not on the map is one line; "Show 25 more stakers"; a shorter note.
- **Step 3, Companies: built.** 90 days and 12 months side by side, sorted by the headings; a place is always among all stakers, also when fewer are shown. Count above, 25 rows, Clear filters, choices remembered, an export with Private Individuals as the last line, outside the ranking (`public/stakers.js`). The note and the form to add a company are folded (`#add-title` opens it); the caution that the newest claims often name no holder is in sight. On a company's page the claims are grouped into stakings, the same as on Activity, each unfolding to its claims (`readStakings`, `/api/companies/staking/:id`); years and the 25 newest claims are folded. A company the research file is unsure of has a tag until the owner has saved it.
- **Step 4, Rules: built.** Types to check apart from those closed for good by law, the largest first, 25 at a time; a search and one choice of what to list; the repeated sentence once above; the form for an own area folded.
- **Step 5, small touches: built.** Data health: the checks of the copy as a table, only the periods too far apart in red, read back from the words of the report (`readFigures` in `src/sync/checks.js`: change it together with those words); sources with problems first, each unfolding; the first sentence of a sync that went well, failures and warnings in full; a failed Windows sync that a later one made good is told calmly. Commodities: months in the headings, sorted by the headings, where the prices come from folded, warnings in sight. A candidate's warnings stand together at its top (tried with a made-up candidate only: none is saved).
- **Left alone:** the map, the order of the rankings, the cards of the followed commodities; other changes to Candidates wait until two or three are saved.

### Five steps after the second evaluation, 1 and 2 January 2027 (migration 075)

Asked for by the owner: is the app too convoluted? Each step was built, reviewed by others than its builder, and tested.

- **Faults.** Saving a candidate waited for a whole sync, since both used lock 7205002; the sync now has 7205003. What rests on a source
  that failed is not worked out again (`stillDue`), so a mine list that is down no longer costs nine minutes of ranking a day. A line on every
  page says when the running app is older than its files. A change on the Rules page could run for hours once one state
  changed: two queries in `src/sync/targets.js` were rewritten, and it takes 3 to 4 minutes. Docker's 64 MB of shared memory made large
  queries fail; the container now has 1 GB.
- **First answer.** Ranked ground opens with ground up to 1 km from new claims, 90 days: 4,607 gold sections on the test copy, where the whole
  ranking has about 98,000. The list shows the distance and the number of new claims within 5 km, which orders nothing: 12 of the first 20
  gold blocks have fewer than five. An old saved "no" gave way once (`mark: 2` in the saved state).
- **Start.** `npm start` and the desktop shortcut start Docker and the database, apply committed migrations after a backup, and start
  the app. Run sync reads what is due or failed.
- **Less to read.** The report has one standing caution and fewer folds; "May not be open", "Closed" and "likely open" are the only names. The
  Rules page keeps real questions under "For you to decide"; naming holders and checking companies are called optional.
- **Behind the scenes.** The prospectivity score is gone, and `app.section_open` is the only calculation of open ground: the two
  had disagreed on about 14,700 sections. The preview of a rule foretold 216,160 acres for the ACEC Chemehuevi and the saved setting
  gave 216,160. `npm run check:sections`: 20 of 20 agree within 5 points. HANDOFF.md was split from this file.

### Third evaluation, 2 January 2027 (its first group is built, see the next part)

Five evaluators, each checked by another. What holds: 32 sections compared with BLM live had the same 153 claims, and the same
withdrawals; the newest backup was restored in 5 min 22 s with equal counts in all 115 tables; no other website or device reaches the app.

- **Shape against text.** About 4,700 active claims name, in BLM's land description, a section their shape does not touch. About 610 sections
  with free ground are named this way, about 280 to 320 of them with evidence and room for 20 claims. Examples: Utah T36S R17W sec. 4, 1,319 acres
  free and named by 50 claims; sec. 3, 1,233 and 40; Idaho T19N R2W sec. 32, 638 and 46. The report shows no claim there. The app reads the text only
  for claims without a shape.
- **Claims not yet entered.** 13,000 to 15,000 at any time. Near new claims 1.5 to 3% of claim-free sections had such claims, about 14 times more often than elsewhere.
- **Lone claims.** Of the first 20 gold blocks 12 rest on five new claims or fewer, 5 on one (live data). Counting only stakings of 5 or more or of a
  tracked company would leave about 800 gold blocks of 1,780. Of the 30 busiest stakings none has a gold block in the first 20; Activity leads there in one click.
- **Waits.** The Explorer opens in about 2.5 s, 1.9 of them for `rankedGround`; `readBest` takes 1.2 s where 0.2 would do; opening a candidate 2.5 s, nearly all `jit`.
- **Sync.** `markMineRepeats` takes 42 s and runs after each of nine lists. Run by Windows alone the round comes every 8 days.
- Changing the steps of Recent staking also changes the period of Ranked ground: 1,697, 4,607 or 13,343 gold sections.

### Claims the map does not show, 2 January 2027 (migration 076)

The first group of the third evaluation, asked for by the owner. Reviewed by two others than its builder; what they found is corrected.

- **Named here, drawn elsewhere.** `claims-on-grid` lists in `claims.claim_named_section` the active claims whose text names a section their
  shape does not reach by 100 m: about 4,150 claims, 7,339 pairs; 1,042 sections with likely open ground are named by 3,150 of them. One section
  number can have several pieces in the grid: a claim on any of them is not listed, which took away 612 false ones. Told in the report (the answer turns
  amber), while outlining, on the candidate and in its files (`src/named-claims.js`). A claim drawn on another part of the same candidate
  counts there and is not told. It closes nothing.
- **Claims not yet entered.** One sentence in the report, on the candidate and in every file: check the county records.
- **Near new claims** rests on `app.staking_group`: stakings of `activity_least_claims` (5) or more, or of a tracked company (`COUNTED` in
  `src/sync/targets.js`), so `staking` runs before `targets`. Gold sections within 1 km, 90 days: 4,145 before, 2,023 after. An edit of a company works out the ground around every
  staking it made or undid: on real data equal to a full run in all 112,458 distances.
- **Activity.** A commodity link of such a staking opens the map with only ground up to 1 km from new claims, in the shortest period that holds the staking.
  Known and left: in about 1 of 100 rows the claims have since closed or split, and the filter can hide the linked ground.
- **Waits.** Opening the Explorer 2.5 s before, 0.8 after; the best blocks near new claims 1.2 and 0.5; one candidate 2.5 and 0.45.
  The best blocks of all evidence still take 1.3.
- **Mine repeats** are marked by one step, `mine-repeats` (55 s), in place of after each of nine lists. A list read again keeps its old marks until then.
- Checks: 487 tests pass; `check:sections` 20 of 20; `check:districts` 24 of 25, Zuni Mountains below.

### Periods, filters and decisions, 2 January 2027

The second group of the third evaluation, asked for by the owner. Pages only, no migration. Reviewed by three others than its builder.

- **Two periods.** One number served Ranked ground and Recent staking. They are now `days` and `step`; what the browser had kept is the start of both. A link
  sets the one of its view. The report names the nearest staking by the period of the view it is opened in.
- **Activity** remembers the period, the order and the number of rows, no longer what leaves rows out (`public/activity-choices.js`). The filters stand in the
  history of the browser tab: Back and reload bring them back on the day they were chosen, the menu does not.
- **Rules.** The headline said "You have no setting of your own: every layer counts as the app reads it" over 17 decisions of the owner: the ACECs,
  8 types of withdrawal and 8 cases. It counts them, and "Show them" lists them (`decided` in `src/rules-page.js`). Six of the cases are also in doubt, as they
  stay open with a warning by the owner's word: they carry both marks.
- Checks: 493 tests pass; each page tried in the browser on the test copy.

### Legal descriptions and counties, 2 January 2027 (migration 077)

The last proposal of the third evaluation, asked for by the owner: in the GeoJSON, KML and Shapefile of a candidate. Nothing on the pages changed.

- **Description** (`src/legal.js`): meridian, township and range from BLM's township id, section, lots, then whole quarter-quarters joined into the usual
  parts: `Mount Diablo Meridian, T. 20 N., R. 43 E., sec. 14, SW1/4`. A test joins all 65,535 choices of the 16 quarter-quarters and reads each text back to just its own ground.
- **Doubt is said.** "Approximately" for cells the app cut itself; "part of" for a quarter-quarter under 30 acres, or one that shares its name with another cell of
  an acre or more; "by the label of BLM only" for a BLM cell that lies in another section, in pieces apart or over 50 acres; "without a description" for pieces that are no quarter; "(not surveyed)"; BLM's own id where its townships or sections share a name.
  "All" of a section never stands where BLM has the section in several pieces (some 3,500 have a surveyed and an unsurveyed one). Where the label of a section names another number than its id, the id is used and both are told.
- Reviewed by two others than its builder, and their findings checked by two more: seven errors, all corrected. Checks: 500 tests pass; a real candidate of the test copy exported in all three formats.
- **Counties**: `land.county`, 414 outlines of the Census Bureau (TIGERweb, public domain), step `counties`, read once in under a minute. A county counts from 5% of a
  cell; one that begins within 200 m is named as near, because the lines are no survey. Checked against the county BLM's listings name for 71,763 claims: 99.8% agree, and most of the rest name the county next to it.
- **Shapefile**: a field holds 254 letters. A longer description ends with how many sections are left out; every cell has its own in the second layer, and the GeoJSON and KML have it whole.

### Untracked stakers looked up and loaded, 2 January 2027

- The 76 claimant names linked to no company, with 100 or more claims entered in 12 months in the 11 states: filings, releases and annual reports read by six researchers, each row tried by
  three checkers. 33 confirmed (a source names the claimant as the company's), 9 identified (project, county and block names agree), 34 without a parent. The 42 hold 8,744 of the 15,033 new claims, each name counted for itself.
- The checkers overturned three "nothing found": Osbourne Minerals is Dateline Resources', Tethered Gold is London BTC Company's, Flasher is Fulcrum Lithium's.
- Market values are of late December 2026, at US$0.693 for a Canadian and US$0.65 for an Australian dollar.
- BCM Resources trades as B in Canada, like Barrick in New York, and the loader knows a company by its ticker: written `B.V`.
- Loaded on the owner's word: 38 companies added and 4 that were there given a claimant, 247 in all. Claims of a large company 223,583 to 226,257, of a tracked one 126,602 to 134,978, untracked 184,611 to 173,561.
  The closeness list gained 638 rows and lost none (11,631 changed); sections within 1 km of new claims of 12 months 17,576 to 17,682.

### More detailed geologic maps (looked into on 28 December 2026, not built: the owner said not now)

- **Free to copy, as vectors**: Nevada 1:250,000 (USGS Data Series 249, `pubs.usgs.gov/ds/2007/249/downloads/249.zip`, 184 MB; about 1.75 times the areas of the present map in a test box); Washington 1:100,000 (69 MB); Oregon OGDC-8 (119 MB); parts of Idaho, Montana and eastern Washington (USGS OFR 2005-1235, 73 MB).
- **Terms unclear, ask first**: Montana 1:100,000, Wyoming 1:100,000, Utah's 583 scans. Arizona Geological Survey: closed to companies. California did not answer.
- **Scans**: the USGS map library (NGMDB) gives single maps by hand, behind a human check that must not be got round; its MapView was down. The Nevada survey's 95 packages of USGS maps nearly all say "Do not reproduce for commercial purposes", although its website says CC BY 4.0: written permission is needed.
- **Proposed order**: Nevada at 1:250,000; a list of the detailed maps at a clicked spot, from the Nevada survey's index of 983 footprints; scans the geologist downloads, laid over the map from a folder.

### Closed land the app still misses (not built)

- **Lincoln and White Pine counties, Nevada.** Two laws withdraw the land that BLM's Ely plan names for disposal (Public Law 108-424, section 102(g); Public Law 109-432, section 311(h)). About 70,000 acres of BLM land there have no closure in the app. Layer: `gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_LPAD/MapServer/0`, `ADMIN_ST='NV' AND LUPA_NM IN ('LCCRDA','WPCCRDA')`, 34 and 24 areas. It often answers "Layer not found" inside a normal reply. The layer shows disposal land, not a withdrawal: the owner decides.
- **Carson City** (Public Law 111-11, section 2601(f)): 19,747 acres withdrawn, but BLM's case NVNV106232670 outlines 4,116.

- **Sales, exchanges and land classifications.** BLM's layer `nlsdbpubgis.blm.gov/arcgis/rest/services/Land_Tenure/Segregations_Lands_Minerals_Both/MapServer/0` holds 5,373 cases in the 11 states that are not withdrawals and close locatable or all minerals (NV 1,173, CA 1,054, ID 756). The app reads the withdrawals layer only. No field says when a closure ended, and the server fails now and then. How much of this ground the app shows open was not measured.
- Already closed: parks, refuges, military, reservations, Reclamation, Corps of Engineers and Energy land, BLM conservation areas, state and private land, and withdrawals that BLM or the Forest Service show closed.

**Acquired land.** Minerals under land the government bought back are leased, not claimed (43 CFR 3811.2-9). But **acquired surface is not acquired minerals**: under Montana's bought-back BLM land, 81% of the minerals are still public domain. So these layers can only be a warning. The first is built (above):

- Forest Service: `services1.arcgis.com/gGHDlz6USftL5Pau/arcgis/rest/services/StaticSnapshotForMobile_LandsAreaStatistics_EDW/FeatureServer/0`, field `STATUS` ("Acquired" or "Reserved Public Domain"). Yearly. Useful in CO, WY and NM, where BLM's mineral maps do not mark acquired minerals; MT, OR, WA and UT mark them already.
- BLM: `BLM_Natl_MLRS_Acquisitions` layer 1 beside the withdrawals service. Good for Bankhead Jones land, poor for other purchases; a missing case proves nothing.
- The national grasslands are managed by the Forest Service (36 CFR 213.1). In Thunder Basin, Comanche, Pawnee and Kiowa 823,500 acres that read as claimable lie on "Acquired" land, which is the most that could be acquired minerals; 208,100 are public domain.
- BLM's exchanges, `Land_Tenure/Exchanges_Case_Disp` on the same server, show land that came back to the government; four cases matched notes on two plats.
- No open map of federal minerals was found for AZ, CA, ID and NV. The Forest Service "Mineral Rights" file covers forest parcels only, and marks some 390,000 acres of forest in those four states whose minerals someone else owns.

### Fourth evaluation, 2 January 2027 (its four groups are built, migration 078)

61 findings, each checked a second time, in four groups: 1 trust; 2 a calmer Explorer and report; 3 calmer other pages; 4 speed and upkeep.

Group 1, what let ground look open, or a warning go unseen:

- **The key of the claims** and "Coloured by" were hidden in every view until a candidate was saved, since the group had no tick to show. Now always there.
- **What is not on the map** (6,826 claims, 104 withdrawals) stood only in the folded "About this map". It is one red line below the colours of every view.
- **Old closures**: only the age of the claims was watched. The oldest source of closed land that is read weekly now counts too, and so does the day the open ground was last worked out. From 9 days on the bar, the red line and the report say so.
- **A tile that could not be read** left a blank patch. The layer is named from the first failed tile where its absence makes ground look open, from the third for others. "Try again" uses `map.refreshTiles`: MapLibre 6.23.1 never asks again for a failed vector tile after `setTiles`, it waits for ever.
- **The report's headline** gave the evidence and left the doubt to the colour. It now gives the verdict, and a test holds one case per reason.
- **Townships without an outline**: BLM's file has sections of 11 townships and no outline of them; 7 have open ground, about 34,000 acres. For four, BLM filed the outline under the number of the next township, which so covered both and had its neighbour's name: T47N R46E in Nevada was shown as T47N R45E, and likewise T18N R10E and T26N R3E in New Mexico and T1N R5E in Wyoming. `land.complete_townships()` gives each its own land and name, also after a reload of the grid. An outline without sections on the same ground (T21N R7.5E in California, filed twice) goes; the number that stays is wrong, which the legal description says.

Tried on a restored copy of the real data, where a candidate could be outlined in T47N R45E. Two reviewers found eleven points; nine held and were corrected, and one of the two refuted ones was made safe too.

Group 2, a calmer Explorer and report. Pages only, and one more answer from `readRanked`; no migration:

- **Ranked ground** opened with about 370 words, the best blocks below settings, key and notes. Now about 200, in a panel under two screens tall instead of three: one line states the ranking, the distance to new claims and the period, and unfolds to the three choices (the owner agreed; on 28 December the main settings were to stay in sight). What is not coloured, how much ground there is and what a new claim is stand under "What the colours mean". A read that fails and a doubt about the mineral stay in sight.
- **Best blocks**: the first 8, one line each, the rest at a click. How many new claims lie near is in the title of each line, and in sight only under 5, also on the button for the lines not shown.
- **The report** told claims, surface and closures twice, above and in folds of their own. Each fact is now one line that opens to its tables; 14 folds became four facts and "More". The outline buttons moved from above the answer to the foot, where they stay in sight.
- **One distance for one block**: the list measured from the block, the report from the nearest part of the section. The report goes by the part its answer speaks of, and names the other where it is nearer.
- A click on a staking names the staker under the title, with a way to its card. While a report is read the map marks the point clicked, no longer the ground before.
- What is unfolded in the report is kept for the browser tab, not for good.
- **Recent staking**: the key gives the periods, their first days in the title of each line; Busiest in view stands above the settings. **Falling open**: "No active claim now, may still be closed".
- The Claims group of the layers, with the key of lode, placer and site, starts folded but in Active claims and land managers.

Reviewed by three others than its builder, and their findings checked by three more: eleven held and were corrected, among them a line that said "no mineral record" over records that do not count.

Group 3, the other pages. No migration:

- **Activity** opened on the newest rows, with none of the ten largest stakings of the month in sight. The five largest stand above the table, under the same choices, unless the table is sorted by claims (the owner chose this over sorting). Twelve controls became three and "More filters". The number of small stakings left out is a button that shows them. The owner had the File button removed: no row had ever been filed by hand, so the way to do it is gone too, and rows go by their date alone.
- **Data health** listed four things under "Needs attention" and none asked for anything. It now opens with "Nothing for you to do" or how many things there are. An old copy of the claims or of closed land and an unfinished update of the database, which only the mark in the bar knew, are named there.
- **The daily check against BLM** compared days BLM had not finished publishing, so it warned after most syncs (327 here and 523 there for the days since 28 December). The day of the copy and the one before it are left out.
- **Commodities**: the ten minerals not followed under one line. The ground of each is the number near new claims (2,023 sections for gold, not 98,653), the same as on the map its link opens; the whole number is in the title.
- **Rules**: 711 words became about 310. How the rules work, the State cases and the forms are folded; the State cases open by themselves while they hold a setting, an area or a change. What four State cases share is said once.
- **Companies**: one line above the table. A stopped app is told in words, as on the other pages.
- **Candidates**, while empty, leads to the best blocks near new claims first. **The menu** mutes the four pages that are not daily work.

Reviewed as group 2 was. Four findings held and were corrected. The one that mattered: a warning that lets ground look open, such as a new monument whose law nobody has read, stood under "To know". Any warning about claims or closed land now asks for the owner unless its sentence is known to leave the ground closed (`KEEPS_CLOSED` in `src/health.js`).

Group 4, speed and upkeep. No migration:

- **Kept answers** (`src/kept.js`): the slow answers are kept until a sync or an edit. Measured on a copy of the real data, before and after, on a second visit: older claims of Recent staking 2.5 s and 0.01 s, claims by year 2.6 and 0.01, Commodities 1.4 and 0.01, the search 0.75 and 0.15. A new choice still takes 1.3 to 1.6 s. The usual ones are read when the app starts.
- **Recent staking** draws the newest groups, the names and the list at once and the older claims when they come. Choices made in a row ask only for the last one.
- **`localhost`** cost 0.2 s on each new connection: Windows tries ::1 first and nobody answered there. The app now listens on both, on this PC only.
- **The map** drew the colours of the land managers until it was up, whatever the view. Every layer now starts as the view wants it, and "Loading the map" stands on the map while something of it is still being read.
- **Limits**: a question of a page ends after a minute; saving a candidate while a sync checks them is refused after 5 seconds, with the reason, instead of waiting without end.
- **Errors** nobody expected are written to `data/app.log`. A database that is busy is no longer called absent.
- **A source that shrank** by more than 10% stopped every later sync for good. Data health shows both numbers and a button takes the new one over, once.
- **A stopped sync** was called settled by any later good run. It now has to have left nothing cut off or late (`isMadeGood`); a server that is down does not count.
- **Backups**: of each of the last 14 days the last copy, so that several in a day do not push out the days before.

Reviewed as the groups before. Four of five findings held and were corrected: Recent staking stayed half read when left too soon and its message of a failure vanished with the first move of the map; a read of prices made a stopped sync good; and two sources had a second limit that the take-over did not reach.

### Mine waste, 2 January 2027 (migration 079)

Asked for by the owner: mine waste and tailings on open land, as a view of its own. It ranks nothing.

- **Sources**, all of the USGS and in the public domain: the features of its topographic maps (6,274 outlines and 17 points in the covered states, mostly of 1940 to 1990, without a commodity) and its National Mine Waste Inventory (423 points: AZ, CO, MT, NM, NV, UT), which names commodity, mine, Superfund and reclaimed status. Read again only when the USGS changed them.
- **Looks right, is not:** layer 20 of the inventory's service, "Mine Waste Sites (points)", holds prospects, pits and adits.
- **Each pile once:** 372 outlines repeat one of another map sheet, which means more than half of them lies inside it, and 148 points of the inventory stand on or within 50 m of an outline of the same kind. The newer map is kept, and the inventory's facts are told with the outline.
- **On open ground:** by `app.section_open`, where half the pile or 5 acres lies on it: 273 free, 385 on ground partly claimed, of 6,194. `placeWaste` runs inside `storeOpen`, so the two never differ. The list says so where the ground may not be open; that holds for 33 of the 273.
- **Reviewed** by others than the builder; every finding held and was corrected. Those that mattered: a small new outline hid the large old field around it (1,929 acres behind 12), the report gave the open acres of the whole pile on a section where none of it is open, and a click far out opened the section beside the pile.
- **Found in passing, not changed:** 61 pieces of partly claimed ground that are closed to all but metals keep under an acre in `acres_nm` with no shape, and `src/tiles.js` and `src/quarters.js` read them as open to other minerals. `openSql` in `src/sync/targets.js` should store 0 there.
- **The mines near** are records within 1 km. Placers count here, unlike in the rankings: dredge tailings are what a gold placer left.
- **Not here yet:** version 2 of the inventory (October 2026, https://doi.org/10.5066/P148EEUA), for all eleven states with tonnage and grade where known. It is a file on ScienceBase, which refuses programs: the owner has to download it. Ask before building the import.

### Updates of the database by the Windows sync, 2 January 2027

Until then that sync refused while a migration was missing, so nothing was read until the owner had started the app. It now makes a backup and applies what is committed, when the app is closed, then syncs. `src/update-database.js` is shared with `npm start`.

Reviewed by two others, whose findings were checked by two more: five held. Git is asked again after the backup, which takes minutes; the app no longer waits for the whole sync when it starts during an update, nor opens while the settings of the Rules page are off the land; and two backups in one second no longer spoil each other. A copy of the app on port 3211 is not seen, which HANDOFF.md says.

## HANDOFF.md as it stood on 1 January 2027

The sections that were shortened or corrected, as they were before. Sections 1 and 9, and the rules for remote services, stand in HANDOFF.md.

Written 24 December 2026, at the end of the planning session, for whoever
continues the build in Claude Code, and kept current after each build session.
Last checked against the code and the database on 26 December 2026, after
Phase 5 was built. This file is self-contained: the planning
conversation and the online spec are not needed to carry on.

- Repository: https://github.com/JayAlexander03/nvr_projectgeneration
- Online spec (same content, owner's Claude account): https://claude.ai/artifact/6EmHp9oGq5o9nRYwCJTciS
- Glossary: [CONTEXT.md](CONTEXT.md). Setup: [docs/setup.md](docs/setup.md).

### Section 2, Where things stand

| Item | State |
| --- | --- |
| Phase 0: spec, data audit, repository layout | Done |
| Database schema and reference data (`db/migrations/001`, `002`) | Written; applied cleanly on a scratch PostgreSQL 16 **without PostGIS** (geometry columns swapped out for that test) |
| Schema on the owner's PC with PostGIS | Applied and verified 24 December 2026 (PostgreSQL 16.4, PostGIS 3.4.3). See section 3 |
| State boundaries and open claims sync | Built, reviewed and run: 605,411 open claims loaded on 24 December 2026 |
| Server and Data health page | Built, reviewed and checked in the browser on 24 December 2026 |
| Grid, surface management, designations and withdrawals | Built, reviewed and loaded on 24 December 2026: 34,966 townships, 1,171,897 sections, 602 surface areas, 46,984 withdrawal cases |
| Withdrawal rules | Drafted in migration 007; the geologist's five decisions are in 008 and 010. The size of a forest case is the smaller of its outline and BLM's recorded acreage, ignoring acreages under 10; the geologist confirmed on 24 December 2026 that the six small sites this affects stay closed (one of them open to gold, silver and copper only). See [docs/withdrawal-rules-review.md](docs/withdrawal-rules-review.md) |
| Claimant names sync | Built in a parallel session, joined and loaded on 24 December 2026: 3,403 claimants, 597,032 holders. The five review findings are fixed, and the listings were loaded again with the fixes |
| Inferred owners | Joined and loaded on 24 December 2026 (migration 009, step `inferred-owners`, source `claims_inferred`). Runs after the claims and all ten listings |
| Claims without a shape | Placed on sections on 25 December 2026 (migrations 011 and 012, step `claims-on-grid`, source `claims_on_grid`): 7,533 of the 15,129, on 10,036 sections. 6,914 in the 11 states cannot be placed. The rule was measured against the claims that have a shape and corrected the same day. See section 10 |
| Explorer map (item 6 of the Phase 1 order) | Built, reviewed and checked in the browser on 25 December 2026: vector tiles from PostGIS, MapLibre from npm, OpenStreetMap background, a report on the section clicked, claim search. It is the start page. See section 10 |
| Phase 2, claim monitoring | Started 25 December 2026. Steps 1 to 6 of 7 are built: the company table, the review file loaded as 195 provisional companies, the owner and tier of every claim (migrations 013 to 021, step `claim-owners`), the Companies page, the Activity page with Notices and Plans of Operations, the closed-claims sync and the Falling open page, and in-app alerts with the Alerts page. Step 7, the two acceptance checks, passes; the app now makes them itself after every sync (step `checks`). The Activity and Falling open pages became views of the Explorer on 28 December 2026. See section 10, Phase 2 |
| Phase 3, prospectivity | Built on 25 December 2026, all seven steps: MRDS loaded, availability and prospectivity for every township and section, the Commodities page, the scored grid and mineral records in the Explorer, and Falling open ranked by prospectivity, a ranking since dropped (migrations 022 to 024; steps `mrds`, `availability`, `prospectivity`). Acceptance: 22 of 25 known districts score 60 or more; 20 of 20 sample sections agree with a second method. The owner confirmed the sample sections and the district list. See section 10, Phase 3 |
| Phase 4, candidates | Built on 25 December 2026: 40-acre cells copied one township at a time, outlining in the Explorer, the Candidates page, export as KML, GeoJSON and Shapefile, a check of every candidate after each sync with an alert, and links from Falling open (migration 025, step `candidates`). The acceptance check passes. See section 10, Phase 4 |
| Phase 5, more evidence | Built, loaded and reviewed on 25 December 2026: Forest Service withdrawals, mine records of ten more sources, mineral ownership, geochemistry (migrations 026 to 030). The Forest Service rules were answered on 26 December (migration 031); the sheet on mineral codes still waits for the geologist. See section 10, Phase 5 |
| git | Local branch `master` tracks `main` on GitHub. The owner pushes, so `git status` shows what GitHub lacks. On 25 December 2026 GitHub held the work up to the Data health page; the claimant, inferred-owner, land and Explorer commits were local |

#### Files

| Path | Contents |
| --- | --- |
| `db/migrations/001_init.sql` | 22 tables in schemas `meta`, `claims`, `land`, `geo`, `app` |
| `db/migrations/002_reference_data.sql` | Settings, five commodities, 27 audited data sources |
| `db/migrations/003_sources_and_states.sql` | MRDS address, retired USFS sources, `land.state`, claim state basis |
| `db/migrations/004_sync_progress.sql` | Expected row count of a sync run, for the progress bar |
| `db/migrations/005_land_sync.sql` | Withdrawal effects, section type, wilderness sources |
| `db/migrations/006_claimants.sql`, `009_inferred_owners.sql` | Claimant tables, listed sections, inferred owners |
| `db/migrations/007_withdrawal_rules.sql`, `008_reviewed_withdrawal_rules.sql`, `010_small_site_size.sql` | How rules are applied, the draft rules, and the geologist's decisions |
| `db/migrations/011_claims_on_grid.sql`, `012_placement_reading.sql` | `claims.claim_placement` (claims without a shape, on their section, with the source and how the township was read) and `claims.township_claims` (open claims per township) |
| `db/migrations/013_companies_and_claim_owners.sql`, `014_company_review_key.sql` | What `claims.company` needs for tiers, who linked a claimant to its company, and `claims.claim_owner` (one row per claim: location date, lead holder, company, tier) |
| `src/db.js` | Database connection pool (5 connections) and transactions |
| `src/arcgis.js` | Read-only ArcGIS client: paging checked against the id list, retries |
| `src/sync/run.js` | One sync at a time, recorded in `meta.sync_run` |
| `src/sync/states.js`, `src/sync/open-claims.js` | State boundaries and open claims |
| `src/sync/grid.js`, `land-status.js`, `withdrawals.js` | Land syncs; `stage.js` holds what they share, `shape.js` repairs polygons part by part |
| `src/sync/claimants.js` | Claimant names and listed sections, one step per listing service (`names-nv` ... `names-wy`) |
| `src/sync/inferred-owners.js` | A probable owner for open claims no listing names, from claims with the same name stem in the same township. Reads only the local database |
| `src/sync/claims-on-grid.js` | Places open claims without a shape on the section BLM's land description or their listing names, and counts open claims per township. Reads only the local database; runs last |
| `src/sync/claim-owners.js` | Step `claim-owners`: the lead holder and tier of every claim, a co-held claim counted once at its highest tier. `rebuildClaimOwners` is the part to call after a company is edited |
| `src/companies/companies.js`, `public/companies.html`, `public/companies.js` | The Companies page: stakers ranked, a profile per staker, and the owner's edits (the app's first data-changing routes besides starting a sync) |
| `src/claim-filters.js` | The choices that narrow the claims of the Explorer views Recent staking and Falling open: claim type, group of holders, one company or claimant |
| `src/sync/closed-claims.js`, `src/falling-open.js`, `public/falling.js` | Step `closed-claims`, which copies BLM's closed claims and keeps them, and the Falling open view of the Explorer: closed claims and overdue payments |
| `src/sync/operations.js` | Steps `notices` and `plans`: BLM's open Notices and Plans of Operations into `claims.operation`; Recent staking shows them (`src/staking.js`) |
| `db/migrations/017_closed_claims.sql`, `018_operations.sql`, `019_operation_case_numbers.sql` | `claims.closed_claim` and `claims.township_closed`; more columns on `claims.operation`; 019 empties that table once so the cases are stored again under BLM's full case number |
| `src/sync/activity.js`, `src/activity.js`, `src/stated.js`, `public/activity.html`, `public/activity.js`, `public/activity-badge.js` | Step `alerts`, run last, which works out the rows of the Activity page; that page and its routes; BLM's commodity names in plain words; the count of what is new beside "Activity" in the bar of every page |
| `public/holders.js`, `public/rows.js` | The active claims of a report, one line per holder; the row that unfolds and the list that starts short, shared by the pages |
| `public/stakers.js` | The ranking of the Companies page in the browser: order, places, filters, doubts, the export |
| `db/migrations/072_activity.sql` | `app.activity`, `app.activity_claim`, `app.activity_state`, and the settings `activity_file_days`, `activity_join_days`, `activity_least_claims`, `activity_follow_days` |
| `db/migrations/020_alerts.sql`, `021_alert_memory.sql` | `app.alert`, now only for alerts about candidates, and `app.alert_item`, now only the memory of Notices and Plans; the older rows in both are left and no longer read |
| `db/migrations/016_claim_township.sql` | `claims.claim_township`, one township per open claim, filled by the `claims-on-grid` step; and the index of 015 remade with the claim type |
| `db/migrations/015_claim_monitor_index.sql` | An index so the ranking never reads the claim shapes |
| `src/companies/review-file.js`, `scripts/load-company-review.js` | `npm run companies:load`: loads `docs/claimant-company-review.csv` as provisional companies and links the claimants it names. Safe to run again: it never changes what the owner set |
| `db/migrations/022_mrds.sql`, `023_scores.sql`, `024_score_history_parts.sql` | MRDS as the USGS service gives it (`geo.mrds`, `geo.mrds_commodity`); the parts of the scores (`app.cell_land`, `app.cell_staking`, `app.cell_mrds`), the weekly township history (`app.township_score_history`), and the scoring settings |
| `src/sync/mrds.js` | Step `mrds`, loaded once: copies the mineral records, keeps the 11 states and their border, marks repeats and district summaries |
| `src/sync/scores.js` | Steps `availability` (six connections at once, one per state) and `prospectivity`. `rebuildMrdsPart` and `rebuildStakingPart` are the parts to call after an edit |
| `src/scores.js`, `public/commodities.html`, `public/commodities.js` | Reads and blends the scores; the Commodities page: priority, weights, MRDS names |
| `scripts/check-districts.js`, `scripts/sample-sections.js` | The Phase 3 acceptance checks: `npm run check:districts` (reads `docs/known-districts.csv`) and `npm run check:sections` (`-- --write` writes `docs/sample-sections.csv`) |
| `db/migrations/025_candidates.sql` | `land.township_cells` (which townships have their cells) and more on `land.quarter_quarter`, `app.candidate`, `app.candidate_cell` and `app.alert`; the settings `cell_min_overlap_acres` and `cell_closed_percent` |
| `db/migrations/056_ranked_ground.sql`, `src/sync/targets.js`, `src/ranked.js`, `public/ranked.js` | Ranked ground: step `targets` (evidence, open ground around the claims, closeness, blocks), reading it for reports and candidates and the settings of what counts, and its colours on the map |
| `db/migrations/058_staking_groups.sql`, `src/sync/staking-groups.js`, `src/staking.js`, `public/staking.js` | Recent staking: step `staking` (claims joined by holder for each period), reading it, and its colours, labels and cards on the map; the website of a company |
| `scripts/load-geophysics.js`, `src/geophysics.js` | Geophysics overlays: copies the magnetic, gravity and radiometric maps once and draws the picture tiles; what each overlay is called, its colours and credit |
| `db/migrations/061_rocks_and_faults.sql`, `src/sync/rocks.js`, `public/rocks.js` | Geology: steps `rocks` and `young-faults`, their tables in `geo`, and the Geology view, fault layers and report part |
| `db/migrations/062_closed_claims_by_company.sql`, `063_gap_between_closings.sql`, `src/sync/past-claims.js`, `src/past.js`, `public/past.js` | Closed claims by company: steps `past-claims` (once) and `past-ground`, reading them, and the view and report part |
| `src/geosoft.js` | Reads the compressed Geosoft grids of the radiometric maps, which GDAL cannot read |
| `src/cells.js` | The 40-acre cells: copies a township from BLM once, cuts ground without BLM cells, and judges each cell free, partly closed, private, closed or claimed (`readFacts`) |
| `src/candidates.js`, `public/candidates.html`, `public/candidates.js` | Saves, lists and reads candidates; the Candidates page |
| `public/outline.js` | The outline mode of the Explorer |
| `src/export.js` | A candidate as KML, GeoJSON or zipped Shapefile, written by hand, no library |
| `src/sync/candidates.js` | Step `candidates`: judges every saved candidate again, marks cells in conflict and raises the alert |
| `db/migrations/026_usfs_withdrawals.sql` to `029_geochemistry.sql`, `030_phase5_review.sql`, `031_forest_service_answers.sql` | Phase 5: the withdrawal kinds and their draft rules, the sources beside MRDS, mineral ownership, samples and township figures; 030 holds what the review changed, 031 the geologist's answers on the Forest Service rules |
| `db/migrations/035_prices.sql`, `src/sciencebase.js`, `src/sync/prices.js`, `src/prices.js` | Prices: the tables `app.price` and `app.price_release`, the read-only client, the step `prices`, and which USGS series stand for which mineral |
| `db/migrations/040_market_prices.sql`, `src/bcentral.js`, `src/sync/market-prices.js`, `test/market-prices.test.js` | Daily metal prices: the table `app.market_price`, the client of the Central Bank of Chile, the step `market-prices` |
| `db/migrations/041_monthly_prices.sql`, `src/worldbank.js`, `src/unzip.js`, `src/sync/monthly-prices.js`, `test/monthly-prices.test.js` | Monthly prices of 13 minerals: the client of the World Bank's page, one file out of a zip, the Excel reading and the step `monthly-prices`; in `app.market_price` as series `wb:...` |
| `db/migrations/034_minerals.sql` | `app.mineral` (the 76 minerals that can be followed: names in the records, on the 2025 critical list or not, how held on federal land), `app.commodity.removed_at`, the view `app.commodity_shown` |
| `db/migrations/032_ground_to_stake.sql`, `033_ground_counts.sql` | The former Ground to stake. The tables are still filled, but no page reads them since 27 December 2026 |
| `src/hub.js`, `src/sync/usfs-withdrawals.js` | Reads a dated copy from ArcGIS Hub; step `usfs-withdrawals` |
| `db/migrations/036_mines_all_minerals.sql`, `037_known_deposits.sql`, `038_more_sample_figures.sql`, `039_kind_from_repeats.sql` | Step 5 of the vision: `geo.mrds.deposit_kind` (lode, placer, both); `geo.deposit`, `app.section_deposit`, the view `app.section_deposit_ground` and its township counts; ranks of 27 more minerals in `geo.sample` |
| `src/sync/mines.js`, `src/sync/mine-minerals.js` | Steps `mines-*`: mine records of the USGS and nine states, and `markMineRepeats`, so that a mine counts once; the words and codes for each of the 76 minerals |
| `db/migrations/042_four_more_mine_lists.sql`, `043_names_and_numbers_of_mines.sql`, `src/download.js`, `src/xlsx.js` | Four more mine lists: their sources, further names and stated numbers (`geo.mrds.other_names`, `same_as`); the file downloader and the Excel reading, both also used by `monthly-prices` |
| `src/sync/deposits.js` | Step `deposits`: the USGS list of known deposits. No score reads it |
| `src/sync/mineral-estate.js`, `src/sync/cell-minerals.js` | Steps `minerals-*`: who owns the minerals in seven states; step `cell-minerals`: the shares per township and section |
| `src/sync/geochem.js` | Steps `geochem` and `township-geochem`: USGS samples, their ranks, and a figure per township |
| `src/samples.js`, `src/sync/sample-dots.js`, `public/geochem.js` | The samples as dots: their places, what is drawn zoomed out (step `sample-dots`, migrations 064 and 065), the key and the part of the report |
| `db/migrations/044_shown_beside_the_scores.sql`, `src/sync/assays.js`, `src/sync/reports.js`, `src/sync/potential.js`, `src/sync/oregon-text.js` | Six sources shown beside the scores, never in them: tables `geo.assay`, `geo.assay_value`, `geo.report`, `geo.potential`, `app.assay_level`, the column `geo.mrds.geology`; steps `assays-emri`, `assays-nm`, `assays-or`, `reports-nv`, `potential-ut` |
| `src/sync/steps.js` | The 77 sync steps in running order; add new ones here |
| `scripts/sync.js` | `npm run sync` runs every step, due or not (states and grid only when missing); `npm run sync -- <step>` runs one. Only `npm start` keeps to the steps that are due |
| `src/server.js`, `src/app.js` | `npm start`: pages and data API on http://localhost:3210 |
| `src/health.js` | What the Data health page shows |
| `src/tiles.js` | Vector tiles for the map, one layer per address (`/tiles/<layer>/z/x/y.pbf`), built with `ST_AsMVT` and kept in memory until a later sync finishes. The layers and their zoom levels are listed at the top |
| `src/explorer.js` | What the Explorer asks for besides tiles: the report on the section clicked, a claim by serial number, claim search. The search box is `src/find.js`, with `src/find-place.js` for townships and `public/coordinates.js` |
| `src/backup.js`, `scripts/backup.js`, `scripts/restore.js`, `scripts/schedule-backup.ps1` | The daily backup, its schedule in Windows, and the restore into a new database |
| `src/sync-process.js`, `src/weekly-start.js` | Runs a sync as a separate process; starts it with the app when due |
| `public/` | Pages, plain HTML, CSS and JavaScript. `explorer.js` is a module: it imports MapLibre from `/vendor/maplibre-gl`, which the server reads from `node_modules` |
| `test/` | `npm test`, 425 tests; all but the ArcGIS client tests make their own scratch database in the container (`test/helpers/scratch-database.js`) and never touch `nvr` |
| `scripts/migrate.js` | Applies migrations once each, tracked in `meta.migration` |
| `docker-compose.yml` | PostGIS 16-3.4 container `nvr-db`, host port 5433, no password |
| `docs/setup.md` | Windows setup guide |
| `docs/Services.docx` | The owner's original list of candidate services |
| `legacy/v0.2/` | Removed on 26 December 2026. The first prototype (Express, SQLite, Leaflet) is in git history up to commit `5990c28`; see section 9 |

### Section 3, Database: running

Done on the owner's PC on 24 December 2026: container `nvr-db` healthy on
127.0.0.1:5433, migrations 001 and 002 applied, a second run reports "database
is up to date". Verified then: 10 geometry columns, all EPSG:4326, each with a
spatial index; 27 sources, 5 commodities, 13 settings.

After migrations 003 to 010, the same day: 12 geometry columns, still all
EPSG:4326 with a spatial index; 30 sources, 27 of them active; 5 commodities;
16 settings. Migrations 011 to 021, applied 25 December 2026, make it 14 geometry
columns, 32 sources and 29 active. Migrations 022 to 025, the same day, add the scores and the candidates (section 10). With 026 to 030 (Phase 5) there are 55 sources, 53 of them active, and 32 settings. This database applied 007 and 008 before 006, and 010 before 009,
because 006 and 009 arrived from the parallel session. The tests apply all of them
in name order on an empty database, and pass.

- No passwords for now. The container uses trust authentication and is bound
  to 127.0.0.1 only. No `.env` file is needed.
- The earlier `role "nvr" does not exist` error probably came from another PostgreSQL, before the
  container existed; port 5433 keeps the app apart from anything on 5432.
- Docker names the volume `nvr_projectgeneration_nvr-pgdata`. Removing it
  (`docker compose down -v`) deletes the database; ask the owner first.

- The folders, branches and databases of the two parallel sessions, `claimants` and `mrds`, were deleted on 26 December 2026 (owner: "Delete everything"). Commit `757a18f` with `docs/claimant-company-review.csv` had been merged first.
- The weekly steps fall due one after another on the evening of 31 December
  2026 (20:33 to 22:50 on this PC). The app looks at start and every
  half hour, and reads along what falls due within two days: from 20:33 on, that is 56 steps
  in one go. To start the app without a sync, put
  the line `NVR_AUTO_SYNC=off` in a `.env` file in the project folder.
- On 25 December 2026 another session's copy of the app was running on port
  3210 from this folder, started before the Explorer existed, so it shows the
  old pages until it is restarted. The browser checks of that day used a second
  copy on port 3211, which starts no sync (`app-check` in `.claude/launch.json`).

All six items of the Phase 1 order in section 8 are built. Left in Phase 1,
both for the geologist:

1. Review the withdrawal rules still marked as drafts (section 11). The
   section report marks every withdrawal rated by one as "draft rule".
2. Hand check 20 sample sections against the Master Title Plat or BLM's own
   viewer: click each in the Explorer (zoom 11 or closer) and compare the
   surface manager, designations, withdrawals and claims the report lists.
   This is the Phase 1 acceptance check (section 8).

Phase 2 (section 8) started on 25 December 2026; its build order and step 1
are in section 10, "Phase 2, claim monitoring". Steps 1 to 6 are built, and the two acceptance checks pass on the data of 24 December; the app
makes them again after every sync (step `checks`, shown on Data health).
Its sync side was partly done already: claimant
names and inferred owners are loaded.

Left out of the Data health page: importing a manual report export. It feeds
claimant names, so it belongs with Phase 2.

### Section 4, How the owner wants to work

- Refine the plan before coding; propose, recommend and ask clarifying questions freely at any stage.
- Build phase by phase, simplest features first.
- Use plugins, subagents and skills. The Engineering plugin was added in the planning session. Subagents were used for the data audit; an independent reviewer per phase was proposed.
- **The owner pushes to GitHub himself.** Do not push. Say when a build is fit to push.
- Open-source software and open data only. No paid data or services.
- One user: a geologist who is also the administrator. No logins or roles.
- Runs on the owner's Windows PC first (project at `D:\Projects\nvr_projectgeneration`); cloud later.
- No passwords for now.

### Section 5, Decisions

| Topic | Decision |
| --- | --- |
| Where the app stops | At a saved candidate |
| Geography | AZ, CA, CO, ID, MT, NV, NM, OR, UT, WA, WY |
| Commodities at launch | Gold, silver, copper, rare earth elements, fluorite. More will follow, chosen by price, market and the government's critical minerals (owner, 26 December 2026) |
| Sync | Weekly; the app starts it by itself, at start or while open, when a source is more than 7 days old, and Windows can start it when the app is closed (`npm run sync:schedule`). Claude has no part in it (owner, 26 December 2026); every sync keeps dated history |
| Scores | Availability per grid cell; what a commodity is ranked by is evidence, kept apart from it |
| Prospectivity (v1) | Retired on 27 December 2026 for Ranked ground (section 10). It was 60% MRDS points, 40% recent staking within 5 km |
| Evidence | Yes or no, never a grade; three kinds within 2 km (mineral record, geochemistry, known deposit), each counted once. Rock and soil samples are evidence, stream sediment and concentrates only support; the Rules page changes that (owner, 27 December 2026) |
| Rankings | Two, never mixed: evidence, or closeness to recent claims (owner, 27 December 2026) |
| Claimed ground | A true outline closes exactly itself. Of a quarter section BLM only names, the acres of its claims are taken off and the rest is "partly claimed"; it can be saved with a warning (owner, 27 December 2026) |
| MRDS points | Those in the cell or within 5 km of its edge count, for townships and sections alike (owner, 25 December 2026) |
| Recent staking | Lode and placer claims BLM entered in the last 90 days, in the cell or within 5 km of its edge (owner, 25 December 2026) |
| No district bias | Ground is scored blind, from the loaded evidence only (owner, 25 December 2026). No list of known districts may feed a score, a weight or a ranking. `docs/known-districts.csv` is read only by `npm run check:districts`, a test run by hand after the scores exist |
| Competitor staking | Weighs in the closeness ranking only, by claimant tier: large tracked company 3, other tracked company 2, untracked company 1, Private Individuals 0.5 |
| Large company | Market capitalization above US$100 million |
| Availability | Share of the cell that is open land and not covered by an active claim |
| Active claims | The word for claims in force everywhere in the app, never "open claims" (owner, 27 December 2026). Ground a claim takes up is never available. A claim counts on a quarter-quarter from 0.1 acre; less is a hairline along a shared boundary (owner, 25 December 2026) |
| Base map | OpenStreetMap only. The owner decided on 25 December 2026 that "never query a government server at map time" covers background tiles too, so no USGS topographic tiles |
| Map library | MapLibre GL JS as an npm dependency, served by the app from `node_modules`; nothing is fetched from a CDN |
| Availability | Computed in Phase 3 with prospectivity, not in Phase 1 (owner, 25 December 2026) |
| Claims without a shape | Placed on the section BLM's land description names, else the one their listing names: on the quarters named, else the whole section. Drawn dashed and labelled approximate. Those that cannot be placed are counted per state on Data health |
| Open land | BLM surface, USFS surface, Wilderness Study Areas (a note is shown on candidates inside one) |
| Private land | Shown by default, flagged "possible, not recommended" |
| Excluded land | Designated wilderness, national monuments, national conservation areas and similar units, Areas of Critical Environmental Concern, other designations that bar mining, withdrawals, undetermined surface manager, every other surface manager |
| Withdrawals | Closed by a rule table of withdrawal type and status (`land.withdrawal_rule`), drafted by the app and reviewed by the geologist before Phase 1 ends; pending applications count as closed |
| Status Records | Do not close land |
| Closed except to metals | Open for all five commodities (`app.commodity.is_metal`). Rare earths are metals, without a warning (owner's last word, 26 December 2026, migration 045). Fluorite always with a warning (`metals_doubt`), since the government's own meaning of "metalliferous" probably leaves it out |
| Mineral estate | In the app since Phase 5 (owner, 25 December 2026). Federal minerals under private surface become their own category, pickable with a warning, never likely open. Federal surface without claimable federal minerals is flagged and stays open |
| Grid by zoom | Township, then section, then quarter-quarter. Townships and sections are scored during sync; quarter-quarters on demand |
| Candidate unit | Quarter-quarter section (40 acres), shown only when outlining candidates |
| Quarter-quarter source | BLM's own cells, copied one township at a time the first time the geologist outlines there, then kept in `land.quarter_quarter` (owner, 25 December 2026). This is the one exception to "never query a government server at map time" |
| Candidate export | KML, GeoJSON and Shapefile of the outline. No printable report (owner, 25 December 2026) |
| Later conflict | Each sync checks saved candidates again. A new claim or closure marks the candidate and its cells and raises an alert; the app never changes an outline by itself (owner, 25 December 2026) |
| Unsurveyed townships | The app builds an approximate 40-acre grid, labelled approximate |
| Candidate statuses | Candidate, Reviewing, then Project or Rejected; changed manually; comments on each candidate |
| Claimant names | Company names shown; masked claimants shown as "Private Individuals" |
| Claims no listing names | Show an inferred owner (from claims with the same name stem in the same township; a second method, by adjoining claims, is built but off), labelled inferred, until a source confirms |
| Company ranking | By activity and by market capitalization; the geologist maintains the company and ticker table, prompted by the app. Private Individuals are shown as their own line, outside the ranking. Rankings group by parent company once linked, else by normalised name |
| Activity window | Last 90 days by default, 12 months as a toggle. These recent windows, and the Activity page, count by the date BLM entered the claim (owner, 25 December 2026): by location date the last 90 days hold 1,105 claims, by BLM's entry date 18,752 |
| Activity history | The time slider and history use each claim's location date, so past years show from day one. Every view says which date it uses |
| Company table | Starts from `docs/claimant-company-review.csv`, loaded as provisional and tracked; the owner corrects it in the app, and a reload never undoes the owner (owner, 25 December 2026) |
| Market capitalization | Typed by hand with its date, starting from the review file. Yahoo Finance has no official API and is not open data; SEC EDGAR is open but gives shares, not price, and only for SEC filers; free tiers of commercial feeds were not tested for Toronto, Vancouver or Sydney listings. A feed can be added later: the owner would open a free account and the app be tested on 20 tickers (25 December 2026) |
| Falling open | Two lists kept apart: "Closed by BLM", from BLM's closed-claims layer, dated "about" by its last-modified date; and "Payment overdue, may lapse", from the listings. Both worded as likely (owner, 25 December 2026) |
| Activity page | Replaces the alerts (owner, 31 December 2026). A table, newest BLM date first. One row per staking: touching claims of one holder that BLM entered within a week of the first. No threshold of claims; those of no tracked company show from 5 claims until asked for all. Filed 90 days after the BLM date, or by hand; never deleted. In-app only, everything in the 11 states |
| Simpler pages | One line per item with its detail a click away, on all pages, nothing lost, step by step (owner, 31 December 2026; section 10, "Simpler pages without losing information") |
| Deposit types | Not modelled |
| Known deposits | The USGS list gives an own mark, and an own colour to likely open ground within 5 km of a deposit with a documented resource. The score and the rule that no list of districts or deposits feeds it stay (owner, 26 December 2026) |
| Lode and placer | The two kinds of claim are drawn, counted and named apart, and mine records say which they are where the source does (owner, 26 December 2026). Gold and other minerals of placers count |
| Later inputs | Phase 5, widened to every mineral on 26 December 2026: newer mine records count in the score, except the black sands of Idaho's own list (rare earths, thorium, titanium, zirconium, hafnium, niobium, tantalum, garnet), which are only shown; those in MRDS keep counting (owner, 26 December 2026). Geochemistry is a township figure beside the score (owner, 25 December 2026; [docs/phase-5-survey.md](docs/phase-5-survey.md)) |
| Prototype | Rebuilt cleanly; v0.2 is only in git history (owner, 26 December 2026) |

### Section 6, Pages

| Page | What it shows | Main actions |
| --- | --- | --- |
| Explorer | Main map: claims, land status, MRDS points, scored grid that refines with zoom | Pick commodity, toggle layers, outline quarter-quarters, save a candidate |
| Companies | Stakers ranked by recent activity and market capitalization; a profile per company | Tag unmatched claimants to a parent company and ticker |
| Candidates | Saved areas as a pipeline, each with scores, land status, neighbouring claimants | Change status, comment, export outline |
| Commodities | Priority list, MRDS aliases, critical-mineral status, weights | Edit weights and aliases |
| Rules | Every land layer in three groups, National, State and Special, with what it counts as and why; own areas; history | Set a layer, one state or one area to Closed, Metals only, Conditional or Open; preview, apply, undo; add an area from a file or a map address |
| Data health | Last sync per source, counts, snapshot dates, warnings | Run a sync, import a manual report export |

### Section 7, Architecture

A local web application, all open source, on one PC.

| Part | Tool | Job |
| --- | --- | --- |
| Database | PostgreSQL 16 with PostGIS (Docker) | Every source, dated history, scores, candidates, company table |
| Sync | Node.js scripts | Page through each remote service, load, compare with the last sync, recompute township and section scores |
| Server | Node.js with Express | Pages, data API, vector tiles straight from PostGIS (`ST_AsMVT`) |
| Front end | MapLibre GL JS | Map and pages (Leaflet struggled at this volume) |
| Base maps | OpenStreetMap raster tiles | Background; the only thing the map fetches from outside |
| Market data | A free quote source, refreshed during sync | Market capitalization; best effort, shown with its date |

The central design rule: **never query a government server at map time.**
Everything is copied into the local database first.

### Section 8, Phases

| Phase | Delivers | Acceptance check |
| --- | --- | --- |
| 0. Foundations | Spec, data audit, repository layout | Done |
| 1. Land and claims base | Claims, land status and grid for 11 states in the database; Explorer map; Data health page | Claim counts per state match BLM's service (done); the land status and claims the Explorer reports agree with hand checks on 20 sample sections |
| 2. Claim monitoring | Claimant enrichment, inferred owners, Activity, Companies and Falling open pages | A week's new claims match BLM's service; top 20 stakers match a manual tally |
| 3. Prospectivity | MRDS load, aliases, both scores at township and section level, Commodities page | Known districts for each commodity rank in the top tier; availability agrees with the hand-checked sections of Phase 1 |
| 4. Candidates | Quarter-quarter outlining, on-demand scoring, Candidates page with report and export | A candidate can be outlined, saved, reopened and exported without overlapping an active claim |
| 5. More evidence | Forest Service withdrawals, mine records, mineral ownership, geochemistry. No cloud: the app stays on this PC | Built (section 10). The checks of Phase 3 pass again: 20 of 20 sections, 23 of 25 districts |

Suggested order inside Phase 1:

1. Database running on the owner's PC (section 3).
2. A shared ArcGIS paging helper (section 10), with tests.
3. Sync BLM open claims into `claims.claim`; record `meta.sync_run` and `claims.claim_event`.
4. Data health page (server skeleton plus one page).
5. PLSS townships and sections; surface management; designations; withdrawals and a draft `land.withdrawal_rule` for the geologist to review.
6. Explorer map with vector tiles.

### Section 11, Open items

- [x] Build Phase 5 (section 10).
- [x] The geologist answered the 7 questions on the Forest Service withdrawal rules: [docs/usfs-withdrawal-rules-review.md](docs/usfs-withdrawal-rules-review.md).
- [x] BLM is not asked whether rare earths count as metalliferous: the owner decided on 26 December 2026 that they are metals. The draft letter was removed.
- [x] Step 1 of the vision, Ground to stake (section 10, last part).
- [x] Step 2 of the vision, 40-acre cells when zooming in (section 10, last part).
- [ ] The geologist's check of how each mineral is held and which carry a warning (`app.mineral`, step 3 of the vision). Compared with law and rulings on 26 December 2026 (section 10). Left to the owner: 17 plain nonmetals still count as metals there, with a warning.
- [x] Prices closer to the day: monthly is enough (owner, 26 December 2026). Do not offer daily ones again. The daily step for the Central Bank of Chile stays built and off: it starts when the owner puts a token in `.env` ([docs/setup.md](docs/setup.md)), and its first sync must then be checked against the bank's own page. The sources of Peru and the US Census in [docs/price-sources.md](docs/price-sources.md) are not built.
- [x] Step 5 of the vision, pieces 1 to 3 (section 10, last part). Pieces 4 (rock types) and 5 (satellite trial) of [docs/step-5-geology-survey.md](docs/step-5-geology-survey.md) wait.
- [ ] Wyoming's list of mines was not read again with the wider rules: the whole Wyoming survey was offline on 26 December 2026. Its 55 earlier records stay; the next sync tries again and should bring about 2,800, nearly half of them sand and gravel. Still offline at a second try. The owner waits for the website and does not want the 2019 copy of the Internet Archive. Still down on 31 December 2026: the server `portal.wsgs.wyo.gov` resets every connection, and the survey's site (https://main.wsgs.wyo.gov/) says its interactive maps are unavailable "due to ongoing technical issues". **When it is back, compare two lists before trusting the sync**: the survey now titles the one step `mines-wy` reads (`Minerals/MinesUpdate/MapServer/0`) "MinesOld", and its current map, Mineral Resources of Wyoming, uses `https://portal.wsgs.wyo.gov/ags/rest/services/Minerals/Mines/MapServer/0`. Its columns have not been seen; if it is the better list, change the address in `meta.source` by a migration and the fields in `src/sync/mines.js`.
- [x] A page to see and change the withdrawal rules: part of the Rules page.
- [ ] The geologist's review of how the mineral ownership codes were read: [docs/mineral-code-review.md](docs/mineral-code-review.md). First question: the national grasslands (question 10 there).
- [x] Rare earth placers of Idaho that are in MRDS keep counting (owner, 26 December 2026). Only the records of Idaho's own list are shown without counting.
- [ ] Owner decisions on defaults of Phase 5: Wyoming's trace code `T` (6 records, not counted) and rare earths in phosphate rock (30 records, counted).
- [x] The folder `legacy/v0.2` stays deleted (owner, 26 December 2026); git history still has it.
- [x] Probably-private land in California, stored as undetermined, stays excluded: it cannot be picked as a candidate (owner, 26 December 2026).
- [x] Database up on the owner's PC with PostGIS; migrations applied (section 3).
- [x] `git init`, first commit and push to GitHub.
- [x] Draft `land.withdrawal_rule` from the product codes in the withdrawals layer.
- [x] The geologist answered the five questions on the draft rules ([docs/withdrawal-rules-review.md](docs/withdrawal-rules-review.md)).
- [ ] The geologist's review of the rules those answers do not cover, due before Phase 1 ends (section 5): 92 of the 94 type rules and all 16 segregation wordings are still `reviewed = false`. They were compared with law and orders on 26 December 2026 (section 10); the Master Title Plats were not read.
- [x] Doubts that only the Master Title Plat can settle: open, with a warning on the map (owner, 26 December 2026; section 10, "Doubtful ground stays open").
- [x] Close the Forest Service monuments, recreation areas and similar areas that a law closes (section 10, migrations 051 and 052).
- [x] Close the strips along wild rivers (section 10, migration 053).
- [ ] Rivers under study that 16 U.S.C. 1280(b) may still close (section 10, "Strips along wild rivers"): no outline read, so they are open.
- [ ] Sales, exchanges and classifications that close minerals: BLM has a public layer the app does not read (section 10, last part). The owner declined measuring it on 27 December 2026.
- [x] Overlay acquired land as a warning, which also answers the national grasslands, and close the Las Vegas Valley (section 10, migration 054).
- [x] Rules page: settings for every land layer, preview, undo, own areas (section 10, migration 055).
- [ ] Owner decision: close the disposal land of Lincoln and White Pine counties, Nevada. The Rules page loads it with one button. Closed takes away 69,831 acres of likely open ground (gold 28 sections to stake); Conditional keeps it open with a warning.
- [ ] Geologist: check the types of withdrawal marked "Not checked yet" on the Rules page.
- [ ] Which possible openings to look up on the Master Title Plat (section 10, "Rules checked against the law").
- [x] Owner decisions before the Explorer was built, taken 25 December 2026: OpenStreetMap is the only background; MapLibre is an npm dependency; availability waits for Phase 3 (section 5).
- [x] The 20 sample sections (`docs/sample-sections.csv`), the hand check of Phases 1 and 3: the owner confirmed on 25 December 2026 that the data is correct. The hand-check columns were left empty.
- [x] `docs/known-districts.csv`: the owner confirmed on 25 December 2026 that the data is correct.
- [ ] Defaults of Phase 3 to confirm or change: the number of records for a full score, 100 weighted claims for full staking, thorium left out of rare earths, and section scores kept without history.
- [x] Availability (Phase 3): kept apart from prospectivity in `app.cell_land` (migration 023); placed claims count by their whole section.
- [x] Explorer: claims coloured by claimant, and an optional layer for the withdrawals in force that do not close land (section 10, "Open items worked through").
- [ ] Activity page (section 10). After a few weekly runs, say whether the first view, 30 days and stakings from 5 claims, is too long or too short (`activity_least_claims`).
- [x] Withdrawal cases that close land but have no shape (105 on 25 December 2026): not placed, but named in the report of the townships they mention (section 10, "Open items worked through").
- [x] Areas of Critical Environmental Concern: the owner confirmed on 24 December 2026 that all stay excluded. Excluding all is the cautious default; many remain legally open, and 5,749 claims have been made in them since 2024.
- [ ] Wilderness Study Areas are open by the owner's decision although their surface limits are stricter than most ACECs. Flagged to the owner; no change requested.
- [x] Migration 003: `usgs_mrds` points at the ArcGIS Online service; the four `usfs_*` sources are retired. Migration 005 brought `usfs_wilderness` back, so three stay retired.
- [x] Claims without a shape: 7,533 are placed on PLSS sections, and the rest are counted per state on the Data health page (section 10, Claims placed on the grid). The placing rule was measured against claims with a shape and corrected on 25 December 2026.
- [ ] Doubtful placements that remain: two claims whose description and listing name townships over 100 km apart (CA106788658, NV106861013; the description wins by rule); the 142 claims placed by a listing point; the 96 claims on undivided blocks, unplaced (an owner decision if they should be shown, marked as a block).
- [ ] The 6,914 claims that cannot be placed, 4,828 of them in Wyoming: nothing in BLM's layer or the listings says where they are. BLM's Serial Number Index report (the manual import planned for Phase 2) may. California and Colorado also place poorly, partly on ground with no loaded sections.
- [x] BLM's 232107 wilderness outlines checked against the wilderness areas (section 10, "Open items worked through").
- [x] BLM's coarse wilderness outlines keep closing the land outside the wilderness itself (owner, 26 December 2026).
- [x] The state mine lists, which are not in `docs/Services.docx`, stay (owner, 26 December 2026). The owner also asked for further state survey data.
- [x] Four of the ten further sources in [docs/state-sources-survey.md](docs/state-sources-survey.md) are built: the mine lists (section 10, "Four more mine lists").
- [x] The other six are built too, shown beside the scores (section 10, "Six sources beside the scores").
- [ ] Only if uranium or vanadium is ever added on the Commodities page: is 500 ppm (0.05%) uranium the right floor for an analysis in Wyoming's uranium list to count as a mineral record, and should vanadium marked only as a by-product stay uncounted? It touches nothing now.
- [x] MRDS (Phase 3): loaded from the ArcGIS service, after migration 022.
- [x] The side sessions `claimants` and `mrds`: folders, branches and databases deleted (owner, 26 December 2026).
- [x] Six claims whose land description names two pieces in free text (such as `SE1/4 of NW1/4 and NE1/4 of SW1/4`) had only the last quarter in `claims.claim_section.quarters`: corrected (section 10, "Open items worked through").
- [x] "Not verified" checked again on 26 December 2026: `mrdata.usgs.gov`, `apps.fs.usda.gov` and `data.fs.usda.gov` still do not answer from this PC. Nothing depends on them. How often the claimant services are refreshed and how they mask names is known only to their publishers.
- [x] Market capitalization is typed by hand and dated (section 5). A feed stays possible.
- [x] The company list was corrected from public sources (owner, 26 December 2026; section 10, "Companies corrected"). The owner can still change any of it on the Companies page.
- [x] The Windows task that syncs when the app is closed is registered (owner, 26 December 2026): daily at 13:30, run once by hand and fine. It has not yet done a full weekly sync by itself; the first is due 31 December.
- [ ] AZGS mine files (AzMILS): moved to mininginfo.azgs.arizona.edu, which answered 503 on 26 December 2026. A sample shows they mostly repeat MRDS; try again some day.
- [ ] One sample export of BLM's Serial Number Index report from the owner, so its import can be designed.
- [x] Daily database backup to the USB disk D: since 25 December 2026: Windows task "NV Resources database backup", 12:30 (docs/setup.md). The first real backup was restored in full and compared with the database, table by table. Both disks are at the same place: a copy elsewhere was offered and declined for now (owner, 25 December 2026).
- [ ] Open one exported Shapefile, KML and GeoJSON in the program the owner uses. Samples are ready in `data/export-samples`; the GeoJSON and KML were read back with equal area, the Shapefile was not opened in a mapping program.

### Section 12, Risks to keep in view

| Risk | Mitigation |
| --- | --- |
| The claimant services are run by one state agency with no published schedule or terms | Local history; manual import of the BLM report as fallback |
| Claimant data lags BLM by weeks | Inferred owner, labelled |
| Claim footprints are quarter sections | Conservative availability, clear labelling, field verification outside the app |
| MRDS is old and uneven, thin for rare earths and fluorite | USMIN, state records and geochemistry, added in Phase 5; still thin for gold, silver and copper after 2011 |
| The app says "likely open", never "confirmed open" | Keep that wording everywhere in the interface |
