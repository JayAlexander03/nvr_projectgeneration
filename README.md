# NV Resources: Project Generation

Internal tool that finds open, prospective ground on BLM and USFS land in the
western United States, tracks claim staking by other companies, and saves
candidate areas for the field crew. It stops at a saved candidate: staking,
filing and vending happen outside the app.

Coverage: AZ, CA, CO, ID, MT, NV, NM, OR, UT, WA, WY.
Commodities at launch: gold, silver, copper, rare earth elements, fluorite.

## Status

Version 0.4.0, Phase 1 built; the geologist's checks remain.

| Done | Next |
| --- | --- |
| Database; syncs of open claims, claimant names, inferred owners, grid, land status and withdrawals; withdrawal rules; claims without a shape placed on sections; Explorer map; Data health page | The geologist's review of the draft withdrawal rules and hand check of 20 sections; then Phase 2, claim monitoring |

## Layout

| Path | Contents |
| --- | --- |
| `db/migrations/` | Database schema and reference data, applied in name order |
| `src/` | Server, data API and syncs |
| `public/` | Pages |
| `scripts/` | Command-line tools (`migrate.js`, `sync.js`) |
| `test/` | Tests (`npm test`) |
| `docs/` | Setup guide, the withdrawal rules review, the brief given to the parallel claimant session (a record) and the original list of services |
| `legacy/v0.2/` | The first prototype, kept for reference; not used by the app |
| `CONTEXT.md` | Glossary of the terms the app uses |

## Getting started

See [docs/setup.md](docs/setup.md) for the setup on Windows. In short:

    npm install
    npm run db:up               (Docker Desktop must be running)
    npm run db:migrate
    npm start                   (then open http://localhost:3210)

Project history, decisions and next steps are in [HANDOFF.md](HANDOFF.md).

## Data

Every source is copied into the local database; the app never depends on a
remote server at query time. The full list of sources, with addresses and
notes, is in the `meta.source` table (see `db/migrations`).

- Claim shapes, status and weekly changes: BLM MLRS map services.
- Claimant names and location dates: Nevada Division of Minerals claim listings.
- Land status: BLM surface management, withdrawals and designations, which include USFS land.
- Grid: BLM PLSS townships, sections and quarter-quarters.
- Map background: OpenStreetMap tiles, the only thing fetched while the map is in use.
- Geology: USGS MRDS.

The app reports ground as likely open, never as confirmed open. County
records and a field check remain necessary before staking.
