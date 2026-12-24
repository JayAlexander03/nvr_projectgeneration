# NV Resources — Project Generation

Find candidate mining-claim areas on BLM/USFS land, score them, and save them as candidates ready for field staking.

## Phase 1 + Phase 2
- Map of BLM unpatented mining claims (MLRS, Not Closed = open) via public ArcGIS REST
- USGS MRDS mineral-occurrence points as geological-signal overlay
- BLM PLSS CadNSDI section grid overlay
- Select a PLSS section-section tile, score it, save as a candidate
- Weekly watchlist of newly appearing claims (new serial numbers vs our cache)
- Staking, location notices, and vending are out of scope

## Stack
- Frontend: vanilla JS + Leaflet (no build step)
- Backend: Node/Express + SQLite (node:sqlite built-in, Node >= 22.5)
- Data: BLM MLRS + USGS MRDS + BLM PLSS CadNSDI public ArcGIS REST services

## Run locally
npm install
npm start
# open http://localhost:3000

## Weekly watchlist
npm run watchlist   # or: node watchlist.js
export STATES=NEVADA,ARIZONA to restrict states

## Endpoints
- GET /api/claims?bbox=...&state=... — BLM claims in bounds
- GET /api/mrds?bbox=...&commodity=... — USGS MRDS points in bounds
- GET /api/plss?bbox=... — BLM PLSS sections in bounds
- GET /api/score?bbox=...&commodity=... — weighted candidate score
- GET/POST /api/candidates — saved candidate areas
- PATCH /api/candidates/:id — set status
- GET /api/watchlist — newly discovered claims

## Repo
https://github.com/JayAlexander03/nvresources_projectgeneration — push when stable.