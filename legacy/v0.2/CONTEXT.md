# CONTEXT.md — domain glossary

Glossary only. No implementation details.

## Terms

**Claim**
A BLM unpatented mining claim located on federal land. Open when its MLRS disposition is "Not Closed". Closed claims are not candidates.

**Claimant**
The person or company who located (staked) the claim.

**Candidate area**
A PLSS section-section tile selected by the user, scored against commodity criticality / MRDS density / proximal-claim count / openness, and saved in the app. The app's scope stops at saving a candidate; physical staking and filing happen outside the app.

**Staking / Vend**
Out of scope. The app never generates location notices, tracks staking deadlines, or handles sales.

**Critical mineral**
A mineral on the USGS / DOE critical-minerals list. List is human-reviewed quarterly.

**Watchlist**
Weekly delta report of newly appearing BLM claims (new serial numbers vs our cache), with location and claimant. Secondary source of candidate areas.

**Openness filter**
Land must be BLM or USFS surface management agency. Private land optional; all other land types excluded.

**PLSS section-section tile**
Public Land Survey System second subdivision — the unit the user selects to mark a candidate area (not a freehand polygon).

**Scoring**
Weighted sum: commodity criticality + MRDS points matching the commodity + proximal claims with same-commodity MRDS points + openness. Weights are config, tuned by the geologist/admin.

**Commodity**
The mineral target (e.g. lithium, copper, gold). Drives MRDS matching and critical-mineral flag.

**Admin**
Single user who is also the only geologist. No email, no password, no roles, no SSO.
