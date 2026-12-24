# NV Resources: Project Generation

Internal tool that finds open, prospective ground on BLM and USFS land in the
western United States, tracks claim staking by other companies, and saves
candidate areas for the field crew. It stops at a saved candidate: staking,
filing and vending happen outside the app.

Coverage: AZ, CA, CO, ID, MT, NV, NM, OR, UT, WA, WY.
Commodities at launch: gold, silver, copper, rare earth elements, fluorite.

## Status

Version 0.3.0, Phase 1 in progress.

| Done | Next |
| --- | --- |
| Repository layout, database schema, reference data | Sync of BLM claims, land status and grid; Explorer map; Data health page |

## Layout

| Path | Contents |
| --- | --- |
| `db/migrations/` | Database schema and reference data, applied in name order |
| `scripts/` | Command-line tools (`migrate.js`) |
| `docs/` | Setup guide and the original list of services |
| `legacy/v0.2/` | The first prototype, kept for reference; not used by the app |
| `CONTEXT.md` | Glossary of the terms the app uses |

## Getting started

See [docs/setup.md](docs/setup.md) for the database setup on Windows. In short:

    npm install
    npm run db:up               (Docker Desktop must be running)
    npm run db:migrate

Project history, decisions and next steps are in [HANDOFF.md](HANDOFF.md).

## Data

Every source is copied into the local database; the app never depends on a
remote server at query time. The full list of sources, with addresses and
notes, is in the `meta.source` table (see `db/migrations/002_reference_data.sql`).

- Claim shapes, status and weekly changes: BLM MLRS map services.
- Claimant names and location dates: Nevada Division of Minerals claim listings.
- Land status: BLM surface management, withdrawals and designations; USFS ownership, wilderness and withdrawals.
- Grid: BLM PLSS townships, sections and quarter-quarters.
- Geology: USGS MRDS.

The app reports ground as likely open, never as confirmed open. County
records and a field check remain necessary before staking.
