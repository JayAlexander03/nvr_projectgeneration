# Phase 5: survey and decisions, 25 December 2026

Every source below was read live from the owner's PC, read-only. A second
checker repeated the figures a decision rests on; where the two differed, the
corrected figure is given. This is the survey before building; what was built
and the final figures are in [HANDOFF.md](../HANDOFF.md), section 10, Phase 5. `mrdata.usgs.gov`,
`apps.fs.usda.gov` and `data.fs.usda.gov` still do not answer this PC.

## The owner's decisions

| Topic | Decision |
| --- | --- |
| Scope | Forest Service withdrawals, more mine records, mineral ownership, geochemistry |
| Geochemistry | A township figure beside the prospectivity score, not inside it. The 60/40 weights stay |
| Federal minerals under private surface | Own category with a "special rules" warning; never counted as likely open; its cells can be picked as a candidate, like private land |
| Federal surface where the layers show no claimable federal minerals | Flagged; availability does not change |
| Idaho rare earth placers | Those of Idaho's own list: shown and labelled, not counted in the score. Those in MRDS keep counting (26 December 2026) |
| State records without a stated licence (UT, WY, CO, MT, NM, Nevada critical minerals) | Used inside the app only, source named on each record, never republished |
| Access away from the PC | Not needed; the app stays on this PC |
| Copy of the backup at another place | Not now |

## Proposed order and defaults

The owner has not been asked about the defaults; they can be changed.

1. **Forest Service withdrawals**, because they correct an error. The geologist
   reviews a rule table for them. Defaults: power sites stay open and coal
   classifications close ground to rare earths and fluorite only, as in the
   draft rules for BLM withdrawals. The same rule on phosphate and oil
   classifications is an assumption to review.
2. **Mine records** for rare earths and fluorite. Gold, silver and copper stay
   on MRDS: 60 to 94% of the sampled state records are already there.
   A mine counts once, whichever sources name it. Fluorine in phosphate rock
   does not count as fluorite.
3. **Mineral ownership**: WY, NM, CO, UT, then OR with WA, then MT.
4. **Geochemistry**: copper and rare earths, then gold and silver. Fluorine as
   points only.

No district list, focus area, deposit rank or mine name may feed a score or the
geochemical figure.

## 1. Forest Service withdrawals

- 141.1 million acres of Forest Service surface are loaded; 102.1 million are under no closing designation or withdrawal, 98.1 million after open claims.
- The 39 largest likely-closing polygons would close about 0.79 million acres that now show as open; smaller ones perhaps 0.3 million more (weak estimate). Flathead MT loses about 30% of its open ground, Tonto AZ about 4%, White River CO 2 to 3%.
- North Fork MT (318,000 acres) and Valle Vidal NM (101,000) are closed to mining claims by Public Law 113-291 and 109-385. Bull Run OR (88,000) was not checked in law. All three show as open today.
- Coal, phosphate and oil classifications over 10,000 acres cover about 1.44 million more acres, mostly in Wyoming, that would close to rare earths and fluorite only.
- 3,017 rows. No field says whether claims are barred; 881 rows have no comment. California (Region 05) has only 48 rows, so a warning must stay on its forest ground.
- Source: ArcGIS Hub copy of the Forest Service layer (CC0), item `a953e647849a4dee962267719990fd2b`:
  `https://hub.arcgis.com/api/download/v1/items/a953e647849a4dee962267719990fd2b/geojson?layers=0&redirect=false&spatialRefId=4326`.
  The unfiltered copy dates from 2 July 2026; a filter makes it prepare a fresh one, which can take minutes. The load must wait, check the file date and ignore letter case.
- Fallback: the Internet Archive's copy of `BdyDesg_LSRS_Withdrawal.gdb.zip` (4.7 MB, October 2026).

## 2. Mine records

- Rare earths: 16,839 sections have a record within 5 km today. All sources add 6,189, or 4,150 without Idaho's placers (2,833 with some available ground, about 1,624 with half or more).
- Fluorite: 30,559 today, about 1,530 more once phosphate rock is left out. About half of that rests on Colorado (uranium descriptions that mention fluorite) and Nevada.
- Weak records to look at: Wyoming rows coded only `T` (279 sections) and Washington's six (87 sections).
- Little is gained in AZ, CA and NM.
- USMIN gives several points per deposit: count one per `Site_ID` and drop `Mineral Region` rows, which are districts.
- Topographic mine symbols (334,390 points) name no commodity, so they cannot be scored. Earth MRI focus areas are drawn partly from known deposits: district bias. Neither is in scope.

| Source | Address |
| --- | --- |
| USMIN deposits | `https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/USMIN_MineralDeposits/FeatureServer` |
| Idaho (public domain) | `https://services.arcgis.com/WLhB60Nqwp4NnHz3/arcgis/rest/services/Mines_and_Prospects_of_Idaho/FeatureServer` |
| Utah | `https://services.arcgis.com/ZzrwjTRez6FJiOq4/arcgis/rest/services/Metal_Mineral_Resources_web3_view/FeatureServer/12` |
| Wyoming | `https://portal.wsgs.wyo.gov/ags/rest/services/Minerals/MinesUpdate/MapServer/0` |
| Washington | `https://gis.dnr.wa.gov/site1/rest/services/Public_Geology/Mines_and_Minerals/MapServer` |
| Montana, the survey's own server (AIM layers) | `https://mbmgmap.mtech.edu/server/rest/services` |
| Nevada | `https://gisweb.unr.edu/nbmg/rest/services/MineralsAndEnergy` |
| Colorado, Bulletin 40 | `https://cgsarcimage.mines.edu/arcgis/rest/services/Minerals/ON_B_40M_Radioactive_Minera_Occurences_of_Colorado/MapServer/0` |
| New Mexico | `https://maps.nmt.edu/server/rest/services/Mining/Mineral_Resources/MapServer` |
| Oregon (2 rare earth, 1 fluorite) | `https://gis.dogami.oregon.gov/arcgis/rest/services/Public/MILO/MapServer/1` |

## 3. Mineral ownership

- Federal hardrock minerals lie under roughly 24 to 30 million acres of private surface in seven states, 2 to 32% of it by state, most in WY, NM and MT. About 91% of sampled points are under no closure or open claim. These are samples, not totals.
- 1 to 6% of BLM and Forest Service surface shows no claimable federal minerals, highest in MT and OR. Part of it is gaps in the maps, hence a flag and not a closure.
- AZ, CA, ID and NV: no usable layer found. They must read "not mapped", never "none".
- The layers do not reliably say under which act the land was patented, and that decides the rules. On Stock-Raising Homestead land, others must file a notice with BLM and give the surface owner 30 days' written notice. The geologist checks the Master Title Plat and the patent.
- Minerals on acquired federal land are leased, not claimed. In Utah these are marked `ACQ` in `Patent_NR`, not in `ALL_MIN`; the loader must read both.
- Ask for named columns only: about 240 MB for six states, plus 540 MB for Montana, less if only its hardrock rows are kept (27%).
- BLM's Stock-Raising Homestead notices (5,523, all 11 states) mostly show past interest: only 163 are not closed. Optional.

| State | Address |
| --- | --- |
| CO | `https://gis.blm.gov/coarcgis/rest/services/lands/BLM_CO_Federal_Mineral_Estate_Solid/MapServer/0` |
| NM | `https://gis.blm.gov/nmarcgis/rest/services/Lands/BLM_NM_Lands_Mineral_Estate/MapServer/0` |
| UT | `https://gis.blm.gov/utarcgis/rest/services/Lands/BLM_UT_Federal_Minerals/MapServer/0` |
| WY | `https://gis.blm.gov/wyarcgis/rest/services/lands/BLM_WY_FederalMineralEstate_HUB/FeatureServer/1` |
| MT | `https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_MT_SSME_Subsurface_Minerals_Polygon/FeatureServer/2` |
| OR, WA | `https://services1.arcgis.com/KbxwQRRfWyEYLgp4/arcgis/rest/services/BLM_OR_Subsurface_Rights_Polygon_Hub/FeatureServer/2` |
| Homestead notices | `https://nlsdbpubgis.blm.gov/arcgishub/rest/services/HUB/BLM_Natl_MLRS_Locatables/FeatureServer/0` |

## 4. Geochemistry

- One USGS service (CC0) holds the old national database, NURE and the reanalyses: `https://services.arcgis.com/v01gqwM5QqNysAAi/arcgis/rest/services/Geochem_features/FeatureServer`. 859,379 rows of sediment, rock and soil in the 11 states, about 778,000 separate samples (estimate). Page by `OBJECTID`: 10 to 20 minutes.
- Remove repeats by `group_id` and by `nure_rec_no`; `group_id` alone counts many NURE samples twice. Choose the best result per element, not one whole row.
- Below detection in sediment: gold 84%, silver 77%, copper 2%, lanthanum 8%. A "below" value with a high limit says nothing and must be dropped.
- Townships with at least 5 sediment or soil sites that have a usable value: copper 30 to 33%, silver 29 to 32%, gold 23 to 25% (NV about 54%, CO and WY almost none), La with Ce and Y 35 to 39%. The rest must read "not enough samples", never zero.
- Sections: only 2.4% hold three or more such sites, so no section figure; show the samples and the township's figure.
- Method to build: rank each value within its own medium and method, then average the ranks of the township's sites. That is stable between random halves (copper 0.87, lanthanum 0.85, gold 0.77); the share of sites in the top tenth is not (gold about 0.5). Rock samples as points only: they were taken more around known mines, and their positions are worse.
- Ranking within rock groups from the USGS geologic map was not tried. Until then a rare earth high can be ordinary granite or heavy-mineral sand.
- Checked afterwards against MRDS, where 0.5 is chance: copper 0.66, gold 0.57 to 0.70, lanthanum 0.76 (few townships).

## 5. Surveyed, not in scope

- **Cloud.** The app has no login and the database no password, so it cannot go online as it is. A 4 GB server costs about $24 a month; reaching this PC through a private network is free with WireGuard, or $8 a month with Tailscale for a business.
- **Copy of the backup elsewhere.** One copy is 952 MB; 7 or 8 fit in a free 10 GB store. Declined for now.
- **California private land.** 48.5 million acres are stored as undetermined, and about 94% of sampled points are in no public land layer, so probably private. They cannot be picked as candidates today, unlike private land elsewhere. Not asked.
- **Sync timer.** Solved on 26 December 2026: the app looks every half hour, and Windows can start the sync when the app is closed (docs/setup.md).
