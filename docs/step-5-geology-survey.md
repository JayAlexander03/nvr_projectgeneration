# Step 5 of the vision: options for better geological evidence

Survey of 26 December 2026. Pieces 1 to 3 were built the same day (HANDOFF.md, end of section 10); the figures below are the estimates made before. Three surveys of open data, then a check that queried the main sources again and corrected the claims that did not hold.

Today a section is coloured for a mineral because old mines and prospects of it lie within 5 km (USGS MRDS, up to 2011; newer lists only for rare earths and fluorite). No option below finds a deposit where nobody has looked.

## Recommended, in this order

| Piece | What it changes on the map | In the score? | Size |
|---|---|---|---|
| 1. Newer mine records for every mineral | More sections coloured, by the present rule | Yes, as mines count today | about 48,000 records, 50 MB |
| 2. Known deposits with a documented resource | A mark, and an own colour for open ground near them that the score leaves blank | Owner to decide; recommended no | 884 records |
| 3. Stream sediment and soil figures for more minerals | A township figure beside the score, as for gold, silver, copper and rare earths | No | about 100 MB |
| 4. Rock types | "Favourable rock mapped nearby" in the report; a tick box to dim the rest | Recommended no | 200 to 400 MB |
| 5. Trial: altered ground seen by satellite, Nevada | Nothing, unless it passes a test | No | 3 GB download |

Sizes and gains are estimates.

### 1. Newer mine records

The app already downloads ten USGS and state lists at each sync and keeps only rare earths and fluorite (`src/sync/mines.js`). Keeping all 76 minerals, and adding layers 6 to 9 of the New Mexico service (uranium), gives about this many more sections of strong evidence that are likely open:

| Mineral | Now | After | Gain |
|---|---|---|---|
| Lithium | 303 | 438 | 45% |
| Uranium | 8,527 | 9,875 | 16% |
| Zinc | | | 11% |
| Vanadium | | | 10% |
| Gold | 25,616 | 28,245 | 10% |
| Copper, tungsten | | | 8% |
| Antimony | | | 6% |

- The method gives 25,616 for gold today where the app has 27,064, so read these as approximate. Colorado's list is left out of them.
- Arizona and California gain almost nothing.
- Traps: Wyoming's trace code; Nevada lithium samples of tens of parts per million; Oregon's 30 "rhenium" records, which look like rhodium; aggregate pits.
- Of Idaho's 4,863 gold records, 1,368 are marked as placers. Placers in MRDS already count.
- Several states give no licence. The present rule goes on: used inside the app, source named, not republished.

### 2. Known deposits with a documented resource

USGS Critical Mineral Deposits of the United States, version 3.0, September 2026 (https://doi.org/10.5066/P9K1HBNT; no access or use constraints). 884 deposits in the 11 states, 605 with a documented resource.

- Measured on MRDS alone, many lie on ground scoring under 60: lithium 14 of 19, copper 62 of 294, uranium 30 of 67, silver 74 of 286. Thacker Pass has no lithium record in MRDS within 5 km.
- Likely open ground near them that the score leaves blank: about 108 sections for lithium, 108 tungsten, 234 uranium, 971 copper.
- If each counted as one ordinary mine, almost nothing would change (lithium 3 sections, uranium 5).
- Gold is not on the list as a mineral of its own.
- The rule in [phase-5-survey.md](phase-5-survey.md) says that no district list, focus area, deposit rank or mine name may feed a score. Some of these deposits are also known districts, one more reason to keep them outside it.

### 3. Sample figures for more minerals

From the USGS sample service the app already copies. Each element was compared, in squares of about 9.5 km, with the MRDS records; 0.5 is chance.

| Antimony | Chromium | Tungsten | Zinc | Lead | Beryllium | Lithium | Copper | Uranium | Vanadium |
|---|---|---|---|---|---|---|---|---|---|
| 0.79 | 0.79 | 0.73 | 0.73 | 0.71 | 0.68 | 0.67 | 0.63 | 0.58 | 0.41 |

- Lithium rests on only 41 squares with a record. Vanadium is worse than chance and should not be shown as evidence.
- Against neighbouring squares only, the good ones fall to between 0.57 and 0.68. It is a figure for a township, not for a section.
- Every other element must pass the same test first. Stone, clay, perlite, zeolites and similar minerals get nothing.

### 4. Rock types

USGS State Geologic Map Compilation (https://doi.org/10.5066/F7WH2N65), or its 2026 replacement (https://doi.org/10.5066/P1A3DQZK, scale 1:1,000,000), to be compared first. Parts are copyrighted: check before loading.

Favourable rock within 1 km, at mineral records against points 3 to 5 km away:

| | At the record | Nearby |
|---|---|---|
| Chromium | 79% | 56% |
| Tungsten | 68% | 56% |
| Gold | 54% | 42% |
| Copper | 51% | 36% |
| Fluorite | 46% | 37% |
| Uranium | 82% | 81% |
| Lithium | 34% | 36% |

- Rock mostly tells the region, which the mine records already do. It cannot pick the best section and cannot rule ground out.
- Intrusive and carbonate rock both within 1 km looks better (tungsten 28% against 14%, copper 21% against 10%), but the pair was picked after seeing the data, so it is a lead, not proof.
- A table of which rocks suit which deposit type would need the geologist's approval.

### 5. Satellite trial

USGS map of rock altered by hot fluids, cells of about 30 m (https://www.sciencebase.gov/catalog/item/58cc1f95e4b0849ce97dce60). The only source here fine enough to tell one section from the next, for gold, silver, copper and molybdenum. It does not see through plants, soil or young cover. It needs GDAL, a free program, once. The file was not opened.

## Left out

- **Distance to faults:** separates little, and depends on how closely each state was mapped.
- **USGS focus areas and the 1998 assessment tracts:** cover 40% and 55% of all sections, and are partly drawn from known deposits.
- **Magnetic, gravity and national radiometric grids:** too coarse for a section.
- **Finer maps of Washington and Oregon:** would make states harder to compare.

## Not checked a second time

Colorado's list, faults, focus area and tract shapes, soil and rock samples, the satellite file, and the licences of the state lists.
