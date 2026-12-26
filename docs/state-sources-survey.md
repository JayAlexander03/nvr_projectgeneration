# State survey data: how fresh it is, and what else could be added

Searched and tested on 26 December 2026, after the owner decided to keep the state
mine lists and asked for more. Every address was called, then checked a second time
by an independent reviewer who also measured the overlap with the app. The
ten under "Worth adding" were all built the same day: four mine lists, then six sources shown beside the scores. Dates are the publisher's; "not given" means the server states none.

The app asks each source again every week, except finished lists, so a change is picked up within a week.
What differs is how often the publisher changes anything.

## The state lists already in the app

| State | Last changed | How often |
| --- | --- | --- |
| Idaho mines | 18 November 2026 | Revised from time to time |
| Oregon mines (MILO-4) | 2026 release | About every two years, by numbered release |
| Utah mines | 2 June 2026, probably a republication; the text says August 2023 | Irregular |
| Washington mines | August 2023 | Irregular |
| Nevada critical minerals | Not given; compiled 2020 to 2023 | Irregular |
| Nevada industrial minerals | A map of 2003 | Finished |
| Wyoming mines | 2018 edition; server offline from this PC | Not given |
| Montana mines | Newest row 2014 | Practically finished |
| Colorado | Digitised bulletin | Finished |
| New Mexico | Not given | No sign of updates |
| Arizona | No mine list to count; mines at work, drill cores and districts are shown since 26 December 2026 | Dated editions of 2025 |
| California | No state list in the app | |

The claim listings per state (claimant names) were all changed on 6 December 2026. Mineral
ownership: Oregon and Washington 15 December 2026, Montana December 2024, the others give no date.
For comparison, MRDS itself, the national list, holds nothing after 2011.

## Worth adding

All of these can be read without an account. Assays, samples and reports are to be shown
beside the scores, not in them: samples were chosen by people looking for ore, or their positions are rough.

| Source | What it adds | Licence |
| --- | --- | --- |
| Nevada, precious metal deposits (NBMG Map 149). **Built** | 1,062 gold and silver deposits with host rock, deposit type and age; 215 of the gold ones have no gold record within 1 km. Estimated 126 to 208 more sections with good gold evidence that are likely open. Nothing after 2005 | CC BY 4.0 |
| Wyoming Uranium Resources Database. **Built** | 277 mines, 33 in-situ sites, 1,358 occurrences, with grades and host rock; changed 18 August 2026 | none named; not for use at finer scale |
| New Mexico Mines Database extracts. **Built** | 379 rare earth, 109 tungsten and 14 lithium mines; 76 rare earth places are over 5 km from any rare earth record in the app | none stated |
| Colorado abandoned mine inventory. **Built** | Workings visited in the field in 1991 to 1999: 935 gold areas, 300 of them over 1 km from a gold record, 40 over 5 km | none stated |
| Oregon assays (MILO-4). **Built** | 15,405 assays at 4,996 places. 601 places with gold of 0.03 oz/ton or more are over 1 km from a gold record. Leave out the names and addresses in the file | access constraints "None"; information only |
| New Mexico critical mineral analyses. **Built** | 3,135 rock samples with a position, strongest for rare earths; 1,350 are over 1 km from a sample in the app | none stated |
| USGS Earth MRI samples, version 12 (federal, all states). **Built** | 6,023 recent samples in the 11 states, about 2,690 at new places; revised about twice a year, last on 15 December 2025 | no constraints |
| Nevada technical reports. **Built** | 861 company reports (NI 43-101 and SEC) for 504 projects, as links; changed 2 December 2026. The two links tried did not open here | none stated |
| Utah, more columns of the list already copied. **Built** | Alteration, deposit model, host rock and structure per mine | none stated |
| Utah industrial mineral potential. **Built** | Mapped favourable rock for bentonite, gypsum and others; only the polygons ranked high or moderate | none stated |

## Good, but something stands in the way

- **Arizona mineral districts** (Contributed Map 25-B): 1,271 outlines with deposit type, close to section scale. The best find for Arizona. **Built**, shown only: the owner decided on 26 December 2026 to use it without asking, since it is public. The pages say "All rights reserved".
- **Arizona drill cores** (367 holes): **built**, shown only, same terms. **Mine files**: their server does not answer; non-commercial licence, and a sample mostly repeats MRDS.
- **Wyoming's own mines and geochemistry**: the server does not answer from this PC. A copy of the 2019 edition sits on a private account and would widen Wyoming's gold ground clearly, but it is unofficial and could vanish.
- **California**: the state's version of MRDS (28,044 rows) holds almost no new mine. It could help find repeats. The list of permitted mines (1,978, CC BY) adds about 15 places.
- **Mining districts** of California, Colorado, Montana, Nevada, New Mexico, Utah and Washington: names for a report. By the owner's rule no district may feed a score.
- **Geologic maps** of single states: wait for the decision on rock types ([step-5-geology-survey.md](step-5-geology-survey.md), piece 4). One national map keeps the states comparable.

## Looked at and left out

Permits, leases and production tables (administrative, no geology), fault maps (tested before, they separate little),
and older samples that the USGS set already holds.

## Addresses of those worth adding

- Nevada Map 149: https://gisweb.unr.edu/nbmg/rest/services/MineralsAndEnergy/PreciousMetals/MapServer/0
- Wyoming uranium: https://services.arcgis.com/ZVXun4Ck7l8zItie/arcgis/rest/services/Wyoming_Uranium_Resources_Database/FeatureServer
- New Mexico mines and analyses: https://geoinfo.nmt.edu/staff/mclemore/projects/mining/REE/ (`NM_REE_mines_deposits_occurrences.xlsx`, `McLemoreMasterChem_altered_v8_000.xlsx`)
- Colorado abandoned mines: https://cgsarcimage.mines.edu/arcgis/rest/services/AML/CGS_USFS_AML/MapServer/1
- Oregon assays: https://gis.dogami.oregon.gov/arcgis/rest/services/Public/MILO/MapServer/7
- Earth MRI: https://www.sciencebase.gov/catalog/item/601963c6d34edf5c66f0d0e5
- Nevada reports: https://services.arcgis.com/CXYUMoYknZtf5Qr3/arcgis/rest/services/NV_TR_Master/FeatureServer/6
- Utah: https://services.arcgis.com/ZzrwjTRez6FJiOq4/arcgis/rest/services/Metal_Mineral_Resources_web3_view/FeatureServer
- Arizona districts: https://repository.arizona.edu/server/api/core/bitstreams/6bd85932-a2b3-4fca-ab78-f3b30d499dfb/content
