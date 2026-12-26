# Forest Service withdrawal rules

Drafted on 25 December 2026; the geologist answered the seven questions on
26 December ([decisions](#decisions-26-december-2026), migration 031). The tables
below show the draft as it was asked about. Rules live in `land.withdrawal_rule`,
agency `USFS`; those not asked about still have `reviewed = false`. A decision on
one single withdrawal goes in `land.withdrawal_case_rule`.

Source: the Forest Service layer EDW_Withdrawal_01, copy of 25 December 2026.
2,968 of its 3,113 withdrawals touch one of the 11 states. Acres are as mapped;
many withdrawals overlap each other or BLM's, so they do not add up to newly
closed ground.

## How a withdrawal is rated

The layer has no field that says whether claims are barred. So:

0. A decision on the single withdrawal comes before everything.
1. If its comment speaks of the mining laws, the comment decides.
2. Otherwise its kind decides, worked out from its type, name and purpose.
3. What is not recognised counts as closed.

| Rating | Withdrawals | Acres | Overlaps counted once |
| --- | --- | --- | --- |
| Closed | 2,531 | 4,010,900 | 3,789,300 |
| Closed except to metals | 118 | 2,751,000 | 2,421,600 |
| Open | 319 | 1,223,300 | 1,196,500 |

## What the comment settles

| Comment | Draft | Withdrawals | Acres |
| --- | --- | --- | --- |
| Withdrawn from, or closed to entry under, the mining laws | Closed | 676 | 965,700 |
| Closed to non-metalliferous, open to metalliferous entry | Closed except to metals | 23 | 14,300 |
| Not withdrawn from the mineral or mining laws | Open | 17 | 98,600 |

Sixteen of the 17 open ones are power sites in Idaho and Montana, which agrees with
the draft rule for power sites. "Withdrawn from all forms of appropriation under
the public land laws", without a word on mining, is not taken as settled: the
kind decides, and all of those are closed.

## Kinds that do not simply close land

| Kind | Draft | Withdrawals | Acres | Why |
| --- | --- | --- | --- | --- |
| Power site: reserve, classification, water power designation | Open | 302 | 1,124,700 | Opened to claims by the 1955 Act; same as the BLM rules |
| Coal withdrawal or classification | Closed except to metals | 30 | 1,153,200 | Same as the BLM rules |
| Phosphate reserve or classification | Closed except to metals | 54 | 878,000 | Assumed to work like coal |
| Oil and gas withdrawal or classification | Closed except to metals | 2 | 618,700 | Assumed to work like coal |
| Geological Survey order, mineral not named | Closed except to metals | 9 | 86,700 | Numbers fall in the coal and phosphate series |

## Kinds that close land

| Kind | Withdrawals | Acres |
| --- | --- | --- |
| Reclamation project | 221 | 852,600 |
| No more precise kind (North Fork and Hermosa Creek are here) | 179 | 688,600 |
| Watershed protection (Bull Run and Methow Headwaters are here) | 18 | 626,700 |
| Roadside zone | 208 | 190,500 |
| Recreation site or area | 592 | 189,900 |
| Power or reservoir project, or not clearly a power site | 248 | 189,400 |
| Other mineral withdrawal (Valle Vidal is here) | 7 | 104,400 |
| Oil shale | 2 | 67,600 |
| Flood control | 20 | 65,700 |
| Administrative site | 283 | 27,500 |
| Stock driveway | 13 | 15,000 |
| Public water reserve | 23 | 13,200 |
| Streamside zone | 10 | 9,100 |
| Site on another agency's land | 21 | 2,100 |
| International boundary strip | 5 | 1,700 |
| Game refuge | 5 | 1,200 |

Checked by name: North Fork MT (428,700 acres mapped), Valle Vidal NM (101,400)
and Bull Run OR (94,500) all come out as closed. For Bull Run the order itself
has not been read.

## Expired withdrawals

Rated as if still in force. An extension is not always recorded, and ground opens
again only when an order opens it. Today this touches three small research areas
in Arizona marked "expired" (1,300 acres, closed). No recorded end date has passed.

## Questions for the geologist (answered below)

1. **Power projects (189,400 acres in the covered states).** The 1955 Act left
   out projects under licence or preliminary permit, and the BLM rules close them,
   so these are closed. Many old licences have surely ended. About 141,500 acres
   carry a project or Federal Power Commission name; the rest name a company, a
   person or a reservoir site. Keep closed?
2. **Oil and gas leasing withdrawal of 1947, northwest Wyoming (616,800 acres).**
   Its name speaks of leasing only, so it may not bar claims at all. Keep it closed
   except to metals, or open it?
3. **Phosphate (878,000 acres).** Is "closed except to metals" right, as for coal?
4. **Geological Survey orders without a mineral (86,700 acres).** The largest is Utah
   No. 111. Treat them like coal and phosphate?
5. **Stock driveways (15,000 acres) and public water reserves (13,200).** The BLM
   rules leave driveways open and water reserves open to metals. Here both are closed.
   Make them the same?
6. **Sodium classification Wyoming No. 18 (320 acres) and Geothermal Baca No. 1
   (1,300 acres).** Closed because the kind is not one of the three above. Treat
   them like coal?
7. **The three areas marked "expired".** Keep closed?

## What the layer cannot tell

California has only 68 withdrawals here, so its forest ground can still look more
open than it is. Boundaries can be approximate: Thompson Divide CO says so itself.

## Decisions, 26 December 2026

| Question | Decision |
| --- | --- |
| 1. Power projects | Keep closed |
| 2. Oil and gas leasing withdrawal of 1947, Wyoming | Open to all. Decided for this one withdrawal; the small petroleum classification of 1916 (1,900 acres, Wyoming) stays closed except to metals |
| 3. Phosphate | Closed except to metals, as drafted |
| 4. Geological Survey orders without a mineral | Closed except to metals, as drafted. That they are coal or phosphate orders is still an assumption |
| 5. Stock driveways | Open, the same as for BLM |
| 5. Public water reserves | Keep closed, although the BLM rule leaves them open to metals |
| 6. Sodium classification No. 18, Geothermal Baca No. 1 | Keep closed |
| 7. Areas marked "expired" | Keep closed |
| Rare earths and fluorite on ground closed except to metals, BLM's and the Forest Service's | Counted as open; fluorite always with a warning, rare earths without one since the owner's later decision of 26 December. This replaces the decision of 24 December |

## What "metals" means in these withdrawals

The geologist asked whether the government defines it, thinking of metals as
everything claimed under the mining law, rare earths and fluorite included. It does,
and its meaning is narrower. The app follows the geologist's decision and says so
wherever such ground is shown. This is research, not legal advice.

- **The test.** A deposit is "metalliferous" if it is worked essentially to produce a
  metal that is used as metal. If its metals are used mainly as compounds, it is not.
  [Consolidated Ores Mines Co., 46 L.D. 468 (1918)](https://www.doi.gov/sites/default/files/uploads/doi_decisions_046.pdf),
  called the controlling standard in
  [Hoover and Whalley, 99 IBLA 291 (1987)](https://www.oha.doi.gov/IBLA/Ibladecisions/099IBLA/099IBLA291.pdf).
- **Locatable is wider.** Until 1912 such land stayed open to all minerals but coal, oil,
  gas and phosphates. Congress then
  [changed that to "metalliferous minerals"](https://www.law.cornell.edu/uscode/text/43/142).
  Claims for clay and pumice on such land have failed.
- **Fluorite** very probably does not count: [BLM lists fluorspar as nonmetallic](https://www.blm.gov/programs/energy-and-minerals/mining-and-minerals/about).
  No decision naming it was found.
- **Rare earths** are not settled. No ruling was found. Against: the main use in the
  United States is catalysts, which are compounds. For: the main use worldwide is
  magnets, and uranium ore changed sides in 1954 once uranium was used as metal.
- **Phosphate reserves**: [Public Land Order 7465 (2000)](https://www.govinfo.gov/content/pkg/FR-2000-10-16/html/00-26427.htm)
  says seven of them in Montana had stayed open to metals.
- **Limit.** All this holds for withdrawals made under the Pickett Act of 1910. The
  authority named in each order was not checked.

On 26 December 2026 the owner decided that rare earths are metals: such ground counts as
open to them without a warning (migration 045), and BLM is not asked. The findings above stay as a
record of the risk. Fluorite keeps its warning. To close
such ground to a commodity again, set `is_metal` to false and `metals_doubt` to
null for it in `app.commodity`; nothing needs scoring again.
