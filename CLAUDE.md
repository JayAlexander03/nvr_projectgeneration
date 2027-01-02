# Project notes for Claude Code

Read [HANDOFF.md](HANDOFF.md) first: it holds the project's purpose, every
agreed decision, the rules for data sources, the current state and the open items.
[docs/history.md](docs/history.md) holds the dated build reports and the data audit: read a part
when a topic needs it (HANDOFF.md, section 10, lists the headings). Where they differ, HANDOFF.md wins.
[CONTEXT.md](CONTEXT.md) is the glossary; use its terms in code and in the interface.

## Working rules

- Do not push to GitHub. The owner pushes; say when a build is fit to push.
- Propose and ask before large changes; build phase by phase.
- Open-source software and open data only.
- Remote data services are read-only. Never call an edit operation on them.
- Do not scrape `reports.blm.gov`.
- The app never queries a government server at map time; sync into PostGIS first.
  This covers background tiles too: OpenStreetMap is the only background.
  One exception (owner, 25 and 26 December 2026): the 40-acre cells of a township are copied
  from BLM the first time the geologist outlines there, then kept.
- The v0.2 prototype was removed; git history has it (`legacy/v0.2`, up to commit `5990c28`). Do not reuse its data access code.

## Commands

    npm install
    npm run db:up        # start PostGIS in Docker (host port 5433, no password)
    npm run db:migrate   # apply db/migrations
    npm run db:psql      # open a SQL prompt in the container
    npm start            # the app, http://localhost:3210 (starts Docker and the database, applies committed migrations, syncs if due)
    npm run shortcut     # once: a shortcut on the desktop that does the same and opens the browser
    npm run sync         # copy every remote source into the database, due or not (50 to 60 minutes; 10 more the first time)
    npm run sync -- grid # run one step; the names are in src/sync/steps.js
    npm run sync -- rules candidates # work out settings of the Rules page again (the page does it by itself)
    npm run sync:schedule # have Windows sync when the app is closed (daily look, docs/setup.md)
    npm run geophysics   # copy the magnetic, gravity and radiometric maps once and draw their overlays (needs Docker)
    npm run companies:load # load docs/claimant-company-review.csv as provisional companies
    npm run check:districts  # known districts against the evidence (docs/known-districts.csv)
    npm run check:sections   # availability of 20 sections worked out a second way
    npm test             # needs the database container running
    npm run backup       # copy the database to D:\Backups now; Windows does it daily (docs/setup.md)
    npm run restore      # the latest backup into a new database, never over the one in use
    npm run db:down      # stop the database, keeping data

## Conventions

- Node.js 22, CommonJS, no build step so far.
- Geometry is stored in EPSG:4326; cast to geography for areas and distances.
- Schema changes go in a new numbered file in `db/migrations`; never edit an applied one.
- The two rankings of Ranked ground, evidence and closeness, are never mixed; evidence is yes or no, never a grade (`src/sync/targets.js`).
- Code that writes `land.surface`, `land.designation` or `land.withdrawal` does it inside `underRules` (`src/land-rules.js`), so the settings of the Rules page are kept.
- Map layers are defined in `src/tiles.js` (what a tile holds) and `public/explorer.js` (how it is drawn).
- The interface says "likely open", never "confirmed open".
