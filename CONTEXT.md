# CONTEXT.md: domain glossary

Glossary only. No implementation details.

## Terms

**Claim**
A BLM unpatented mining claim or site on federal land, identified by its serial number. Open while BLM's disposition is anything other than closed.

**Claimant**
The person or company holding a claim, as a source spells it. Several claimants can belong to one company.

**Private Individuals**
How the app shows a claimant whose name the source has masked.

**Inferred owner**
A probable claimant assigned to a claim no listing names, taken from claims with the same name stem in the same township. Shown as inferred until a source confirms the holder.

**Company**
A parent company maintained by the geologist, with ticker and market capitalization. Large means above US$100 million.

**Commodity**
The mineral target. At launch: gold, silver, copper, rare earth elements, fluorite.

**Critical mineral**
A mineral on the 2025 US List of Critical Minerals. Silver, copper, the rare earths and fluorspar are on it; gold is not.

**Open land**
BLM surface, USFS surface, and Wilderness Study Areas.

**Private land**
Shown by default and flagged "possible, not recommended".

**Excluded land**
Designated wilderness, national monuments, national conservation areas and similar units, Areas of Critical Environmental Concern, strips along wild rivers, other designations that bar mining, withdrawals, land with an undetermined surface manager, and every other surface manager.

**Acquired land**
Land the government bought, was given or had transferred to it, as opposed to original public domain. Minerals that came with it are leased, not claimed. Counted as open, with the warning Check before staking.

**Withdrawal rule**
A table, reviewed by the geologist, that says which withdrawal types and statuses close land to location.

**Mineral estate**
Who owns the minerals, which can differ from who manages the surface. Mapped for seven states; the others read "not mapped". It never changes availability.

**Private land over federal minerals (split estate)**
Private surface under which the United States kept the hardrock minerals. A category of its own: possible under special rules, can be picked for a candidate, never counted as likely open.

**Minerals not shown**
Federal land where the map shows no federal minerals open to claims. Flagged; it stays open in the scores, because the maps have gaps.

**Not counted**
A mineral record that is shown and does not enter the score: black sand of Idaho's own list, fluorine in phosphate rock, a trace, or a sample of ordinary ground.

**Lode and placer**
The two kinds of mining claim. A lode claim holds minerals in solid rock, a placer claim those in loose sand and gravel. A mineral record is called one or the other only where its source says so.

**Known deposit**
A deposit on the USGS list of critical mineral deposits. Shown as a diamond; never part of a score.

**Near a known deposit**
Likely open ground within 5 km of a known deposit with a documented resource, where the mineral records alone are too few for Ground to stake. It has a colour of its own.

**Geochemistry**
A 0 to 100 figure for a township: where its sediment and soil samples stand among all samples of the same kind and method. About 50 is ordinary. Shown beside prospectivity, never part of it.

**Analysis**
A laboratory result of one sample from Earth MRI, New Mexico or Oregon, shown beside the scores and never in them. Unlike a geochemical sample of the USGS it feeds no township figure.

**Grid**
Township, section, and quarter-quarter section (40 acres). The map shows larger cells when zoomed out and smaller cells when zoomed in.

**Prospectivity**
A 0 to 100 score for a grid cell and commodity: mineral records matching the commodity (60%) plus claims BLM entered in the last 90 days, weighted by claimant size (40%), both in the cell or within 5 km of its edge. The weights are editable per commodity.

**Availability**
The share of a grid cell, 0 to 100, that is open land under no closing designation, closing withdrawal or active claim. Ground closed except to metals counts as open to every commodity; for fluorite, and other minerals the government may not call metals, it carries a warning. Rare earths are metals (owner, 26 December 2026).

**Rule**
A setting of the owner over a land layer, made on the Rules page: Closed, Metals only, Conditional or Open. A layer without one counts as the app reads its source and the law.

**National, State and Special case**
How far a rule reaches: every state, one state, or one named area or withdrawal. A State case replaces a National one, a Special case replaces both.

**Conditional**
Counted as open, with a warning to check something before staking, usually the Master Title Plat.

**Own area**
An outline the owner added on the Rules page. It decides the ground inside it, except what a law closes for good.

**Commodity**
A mineral the company follows: it is on the Explorer and scored. Added and removed on the Commodities page, from the minerals named in the mineral records. Each is staked with a claim, leased, sold, or depends on the kind; only what can be staked has ground to stake.

**Ground to stake**
Sections with strong evidence of a commodity (mineral score 60 or more) that are at least 50% likely open. What the map opens on. Recent staking is marked on it and never ranks it. A township is coloured by how many such sections it holds; from zoom 13 each 40-acre cell is judged on its own.

**Candidate**
A set of quarter-quarter sections saved by the geologist for one commodity. It cannot be saved over an active claim or closed ground.

**Conflict**
A cell of a saved candidate that has since been claimed or closed. The candidate is marked and an alert raised; the outline changes only when the geologist changes it.

**Cell**
A quarter-quarter section, or a lot, as BLM draws it; approximate where BLM has none. Free, free in part, private, closed or claimed; the last two cannot be picked.

**Candidate status**
Candidate, Reviewing, then Project or Rejected. Changed manually. Comments can be added.

**Activity**
New claims, Notices and Plans of Operations across the 11 states, shown as a hotspot map over the last 90 days or 12 months.

**Falling open**
Claims recently closed or past their next payment date, ranked by the prospectivity of the ground beneath.

**Sync**
The weekly copy of every source into the local database. The app starts it by itself when a source is more than 7 days old, and it keeps dated history.

**Staking / Vend**
Out of scope. The app never generates location notices, tracks staking deadlines, or handles sales.

**Admin**
Single user who is also the only geologist. No email, no password, no roles.
