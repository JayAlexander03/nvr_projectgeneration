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
- The data lives in a Docker volume named `nvr-pgdata` and survives restarts.
- `npm run db:down` stops the database without deleting data.

## 3. Create the tables

    npm run db:migrate

The first run prints one `applying` line per file, then `applied 3 migration(s)`. Running it again prints `database is up to date`.

## 4. Copy the claims

    npm run sync

Copies BLM's open claims into the database, about three minutes. Run it again at
any time; it records only what changed.

## Checking

    npm run db:psql

Then, at the `nvr=#` prompt:

    SELECT postgis_version();
    SELECT count(*) FROM meta.source;     -- 28
    SELECT code, name FROM app.commodity ORDER BY priority;
    \q

## Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `role "nvr" does not exist` | The command reached a different PostgreSQL, not the app's container | Check that no `.env` file sets `PGPORT=5432`; the app's database is on 5433 |
| `cannot connect to the database` | The container is not running | Start Docker Desktop, then `npm run db:up` |
| `port is already allocated` | Something else uses port 5433 | Create `.env` with `PGPORT=5434`, then `npm run db:up` again |

## Optional settings

The defaults work without any settings file. To change the port or names,
copy `.env.example` to `.env` and edit it.

## Backups

The PC holds the only copy of the sync history. Until the app has its own
backup command, take a copy now and then with:

    docker exec nvr-db pg_dump -U nvr -Fc nvr > backups\nvr.dump
