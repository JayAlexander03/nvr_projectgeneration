# Setup on Windows

The app needs Node.js 22 or later and Docker Desktop. The database
(PostgreSQL 16 with PostGIS) runs in a Docker container.

## 1. Install dependencies

In the project folder:

    npm install

## 2. Start the database

Make sure Docker Desktop is running, then:

    npm run db:up

The first run downloads the database image, which can take a few minutes.
The command returns once the database is ready.

- The database listens on port **5433** of this PC only. Port 5433 is used on
  purpose: another PostgreSQL may already be using the default port 5432.
- No password is needed. Nothing outside this PC can reach the database.
- The data lives in a Docker volume that Docker names
  `nvr_projectgeneration_nvr-pgdata`, and survives restarts.
- `npm run db:down` stops the database without deleting data.

## 3. Create the tables

    npm run db:migrate

The first run prints one `applying` line per file, then how many were applied. Running it again prints `database is up to date`.

## 4. Start the app

    npm start

Open http://localhost:3210. The first start copies every source into the
database: open claims, claimant names, the grid, land status, withdrawals, mineral
ownership, mine records and rock samples. That takes about 45 minutes; the page shows the progress. After that the
app syncs by itself: at start and every half hour it looks whether a source is more than 7 days
old, and reads along what falls due within two days. **Run sync** does it at once. `npm run sync` copies every source again without the app, whether
it is due or not. To start the app without a sync, put the line
`NVR_AUTO_SYNC=off` in a file named `.env` in the project folder.

Press Ctrl+C in the window to stop the app. Stopping it during a sync is safe:
the data stays as it was before that sync.

## Syncing when the app is not open

    npm run sync:schedule     # once; running it again only renews the task

Windows then looks every day at 13:30, or as soon as the PC is on again, whether a sync is
due, and runs it if so. Docker Desktop must be running; the task waits up to 15 minutes for it.
`npm run sync -- --due` does the same by hand. After each sync the app checks its copy against
BLM's own counts; the result is on the Data health page, under "Checks of the copy".

## Geophysics overlays

    npm run geophysics        # once, after the first sync; takes a few minutes

Copies the magnetic, gravity and radiometric maps (about 185 MB) and draws the pictures the Explorer shows
under Layers, Geophysics. They are kept in `data/geophysics`, not in the backup. Docker Desktop must be running;
the first run also fetches GDAL as a Docker image (about 150 MB). `npm run geophysics -- --again` copies everything anew.

## Checking

    npm run db:psql

Then, at the `nvr=#` prompt:

    SELECT postgis_version();
    SELECT count(*) FROM meta.source;     -- 72
    SELECT code, name FROM app.commodity ORDER BY priority;
    \q

## Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `role "nvr" does not exist` | The command reached a different PostgreSQL, not the app's container | Check that no `.env` file sets `PGPORT=5432`; the app's database is on 5433 |
| `cannot connect to the database` | The container is not running | Start Docker Desktop, then `npm run db:up` |
| `port is already allocated` | Something else uses port 5433 | Create `.env` with `PGPORT=5434`, then `npm run db:up` again |
| `port 3210 is in use` | The app is already running, or another program uses the port | Open http://localhost:3210, or set `APP_PORT` in `.env` |

## Optional settings

The defaults work without any settings file. To change the port or names,
copy `.env.example` to `.env` and edit it.

## Daily metal prices

The Commodities page shows whether copper, gold, silver and lithium are rising or
falling. The prices come from the Central Bank of Chile, free, with an account of your own:

1. Open https://si3.bcentral.cl/Siete/EN/Siete/API?respuesta= and press **Register**.
2. Log in there, read the terms, accept them if you agree, and press **Activate API usage**.
3. Open https://si3.bcentral.cl/siete/en, then **My Account**, **Apikey Token**, **Copy token**.
4. In the project folder, open the file `.env` (create it if there is none) and add one line:
   `BCCH_TOKEN=` followed by the token. Git leaves this file out. Do not send the token to anyone.
5. Run `npm run sync -- market-prices`. After that the app reads new prices by itself, about twice a day while it is open.

The token is valid for a year. When it has run out, Data health and the Commodities page
say so: renew it in **My Account** and replace the line. The open app uses it within half an hour.

## Backups

Candidates, comments, companies and the sync history exist only in the database.
Have Windows copy it every day at 12:30, or as soon as the PC is on again:

    npm run backup:schedule   # once; running it again only renews the task

- The copies go to `D:\Backups\nvr_projectgeneration`, on another disk than
  Docker's. For another folder, set `BACKUP_DIR` in `.env`.
- Kept: the latest 14, and the last one of each of 12 months. About 1.1 GB each since Phase 5.
- Docker Desktop must be running; the task waits up to 15 minutes for it.
- The Data health page shows the last backup and warns when it is over 3 days old.
  `backup.log` in the folder says what each run did.
- `npm run backup` makes one now.

To get data back:

    npm run restore                       # the latest backup, into a new database nvr_restored
    npm run restore -- <file> <database>  # another file, or another name

A restore never changes the database in use. To switch to the restored one, put
`PGDATABASE=nvr_restored` in `.env` and start the app again. On a new PC, first do
the steps above up to `npm run db:up`.
