# Withdrawal rules

Drafted and partly reviewed on 24 December 2026. The geologist answered the five
questions at the end. The rules they settle are stored with `reviewed = true`;
the rest are still drafts, in `land.withdrawal_rule` and `land.segregation_rule`.

## Where the segregation field comes from

BLM's withdrawals layer, field `SEG_MIN`, shown as "Segregation (Mineral)":
`https://nlsdbpubgis.blm.gov/arcgishub/rest/services/HUB/BLM_Natl_MLRS_Withdrawals/FeatureServer/1`

The app stores it in `land.withdrawal.mineral_segregation`. `SEG_SUR` beside it is
the surface estate and is not used.

## How a withdrawal is rated

0. A decision on the single case comes before everything (`land.withdrawal_case_rule`).
1. BLM's own segregation field on the case decides, when it is filled in and clear. NONE there opens the land, with a warning where land of that type is normally closed (last part of this page).
2. Otherwise the rule for the withdrawal's type decides.
3. A pending application always closes the land (agreed earlier).

| Rating | Gold, silver, copper | Fluorite, rare earths |
| --- | --- | --- |
| Open | Open | Open |
| Closed except to metals | Open | Closed |
| Closed | Closed | Closed |

## Types that do not simply close land

| Type | Draft | Why |
| --- | --- | --- |
| 232113 Forest Service National Forests | Open; cases under 100 square kilometres follow their own field | It is the forest itself; the small ones are sites. The size is the smaller of the outline and BLM's recorded acreage, ignoring acreages under 10 |
| 231104 Public water reserve | Closed except to metals | Public Water Reserve 107 |
| 231116 Coal and other minerals | Closed except to metals | Old coal withdrawals allowed metal mining |
| 231109, 231110, 231112 Power sites | Open | Opened to claims by the 1955 Act |
| 231108 Stock driveway | Open | Reserves surface use, not minerals |
| 232106 Forest elimination | Open | Land removed from a forest |

The other 84 types close land unless the case's own field says otherwise (NONE opens it, with a warning):
parks, refuges, military, reclamation, Indian lands, wilderness and so on.

## Wordings of the segregation field

| Wording | Draft |
| --- | --- |
| LOCATABLE MINERALS; ALL MINERALS; ALL; LOCATABLE/LSBL MINERALS; NOT OPEN TO MINING; NOT OPEN TO ENTRY; OPN MIN LSE, CLSD MINING; ALL MIN WITH EXCEPTION | Closed |
| CLSD-EXCP METALIFRUS MNG | Closed except to metals |
| NONE (with a warning on types that normally close land, see the last part); LEASEABLE MINERALS; GEOTHERMAL; SALEABLE MINERALS | Open |
| SUBJECT TO SEC.24 OF FPA; OTHER OR COMBINATIONS; UNKNOWN | Not settled: the type decides |

## Decisions, 24 December 2026

| Question | Decision |
| --- | --- |
| The 39,777 Status Records, old entries with no name, date or segregation | Leave open |
| Nevada case NVNV105892456, 18,100 square kilometres, Interim | Keep open. BLM's status date for it is 24 September 2017 |
| Small forest cases (232113 under 100 square kilometres) that say they are closed | Closed |
| Areas of Critical Environmental Concern | Closed, all of them |
| Rare earths under "closed except to metals" | Counted as non-metals, so closed. Changed on 26 December 2026: open with a warning, and fluorite too ([why](usfs-withdrawal-rules-review.md#what-metals-means-in-these-withdrawals)) |

Facts worth remembering when these come up again: about 23% of the land the first
draft left open lies under a Status Record whose type would normally close it, and
5,749 claims have been made in Areas of Critical Environmental Concern since 2024.

## Checked against law and orders, 26 December 2026 (migrations 048 to 050)

**The owner decided on 26 December 2026: ground stays open unless a map service shows it closed.** The
cases marked "warning" count as open and are drawn on the map as "check the Master Title Plat".

| Case | Why |
| --- | --- |
| Warning: NONE on 234400 (federal power projects) | A permit or licence closes the land (16 U.S.C. 818). 358 cases; some may have lapsed |
| Warning: NONE on 231201, 231202, 231270 (reclamation) | Closed until the Secretary opens it (43 CFR 3816.1). 25 cases |
| Warning: NONE on 231111, 231307 (Indian power sites) | Land inside a reservation is closed (43 CFR 3811.2-3). 4 cases |
| Warning: NONE on 231126 (reservoir site reserves) | The orders were not read. 2 cases |
| Warning: NONE on any other type that closes land | 509 cases in all, with those above |
| Warning: Colorado oil shale COC 001269, parts 02, 04, 05, 08 | Public Land Order 4522; Order 7516 released only named townships |
| Piedra COCO106279155, Roubideau COCO106278685 closed | Pub. L. 103-77, section 9 |
| El Mirage CACA105843824 closed | 16 U.S.C. 410aaa-91 |
| Placitas NMNM106239540 closed | Public Land Order 7940 |
| Warning, not for metals: Potash Reserve 7, NMNM106092934 | Reserves of this kind leave metals open |
| Warning: oil shale WYWY105904564, drawn from its order's list | BLM publishes no outline; Public Land Orders 4522 and 7726 |

Confirmed as they stand: power sites open (not under a licence or permit; a placer claim waits
60 days), stock driveways open, water reserves open to metals only.

The possible openings, and what they wait for, are in [HANDOFF.md](../HANDOFF.md), section 10,
"Rules checked against the law".
