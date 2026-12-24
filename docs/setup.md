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

The first run prints one `applying` line per file, then `applied 10 migration(s)`. Running it again prints `database is up to date`.

## 4. Start the app

    npm start

Open http://localhost:3210. The first start copies every source into the
database: open claims, claimant names, the grid, land status and withdrawals.
That takes about half an hour; the page shows the progress. After that a sync
runs at start when the last one is more than 7 days old, or when you press
**Run sync**. `npm run sync` copies every source again without the app, whether
it is due or not. To start the app without a sync, put the line
`NVR_AUTO_SYNC=off` in a file named `.env` in the project folder.

Press Ctrl+C in the window to stop the app. Stopping it during a sync is safe:
the data stays as it was before that sync.

## Checking

    npm run db:psql

Then, at the `nvr=#` prompt:

    SELECT postgis_version();
    SELECT count(*) FROM meta.source;     -- 30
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

## Backups

The PC holds the only copy of the sync history. Until the app has its own
backup command, take a copy now and then with:

    docker exec nvr-db pg_dump -U nvr -Fc nvr > backups\nvr.dump
