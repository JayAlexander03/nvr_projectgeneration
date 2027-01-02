# Setup on Windows

## Every day

Double-click **NV Resources** on the desktop. It starts Docker and the database when they are off, applies an
update of the database after making a backup, starts the app and opens the browser. Keep its window open while
you use the app; close it to stop the app. Syncs and backups run by themselves.

- A red line at the top of a page says the app was updated: close its window and double-click the shortcut again.
- A red mark beside **Data health** says something needs you: old claims, a sync that stopped, or no backup.
- No shortcut yet, or the project folder has moved: run `npm run shortcut` once in the project folder.

The rest of this page is for setting the app up, moving it, and repairs.

The app needs Node.js 22 or later and Docker Desktop. The database
(PostgreSQL 16 with PostGIS) runs in a Docker container.

## 1. Install dependencies

In the project folder:

    npm install

## 2. Make the shortcut

    npm run shortcut

Then use it as above. The next three sections say what it does, step by step; `npm start` does the same without opening the browser.

## 3. The database

    npm run db:up

The first run downloads the database image, which can take a few minutes.
The command returns once the database is ready.

- The database listens on port **5433** of this PC only. Port 5433 is used on
  purpose: another PostgreSQL may already be using the default port 5432.
- No password is needed. Nothing outside this PC can reach the database.
- The data lives in a Docker volume that Docker names
  `nvr_projectgeneration_nvr-pgdata`, and survives restarts. Docker Desktop keeps it on C:,
  wherever the project folder is; see "Moving to another computer".
- `npm run db:down` stops the database without deleting data.

## 4. The tables

    npm run db:migrate

Prints one `applying` line per file, then how many were applied, or `database is up to date`. Starting the app does this by
itself, after a backup, and so does the daily sync of Windows while the app is closed; files that are still being written (not in Git) it leaves alone.

## 5. The app

    npm start

Open http://localhost:3210. The first start copies every source into the
database: active claims, claimant names, the grid, land status, withdrawals, mineral
ownership, mine records and rock samples. That takes an hour or more; the page shows the progress. After that the
app syncs by itself: at start and every half hour it looks whether a source is more than 7 days
old, and reads along what falls due within two days. **Run sync** on the Data health page reads at once what is due or failed;
**Read everything again**, there under Sources, and `npm run sync` copy every source, which takes about an hour. To start the app without a sync, put the line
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
    SELECT count(*) FROM meta.source;     -- about 90
    SELECT code, name FROM app.commodity ORDER BY priority;
    \q

## Troubleshooting

| Message | Cause | Fix |
| --- | --- | --- |
| `role "nvr" does not exist` | The command reached a different PostgreSQL, not the app's container | Check that no `.env` file sets `PGPORT=5432`; the app's database is on 5433 |
| `cannot connect to the database` | The container is not running | Close the app and start it again |
| `port is already allocated` | Something else uses port 5433 | Create `.env` with `PGPORT=5434`, then `npm run db:up` again |
| `The database is missing an update` | The code is newer than the database, so nothing syncs. Windows applies the update by itself only while the app is closed | Close the app and start it again: it applies the update after a backup |
| `stopped: the source has 960 records, more than 10% fewer than the 1080 of the last sync` | The source lost records, by a fault or for a good reason. The copy before it stays in use, and every later sync stops there too | Look it up at the source. If it is right, press **Take over** on the Data health page; it counts once |
| `Something went wrong` | An error nobody expected | The cause is in `data/app.log` |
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
- Kept: the last one of each of 14 days and of 12 months, and the newest three whatever their day. About 2.1 GB each in December 2026.
- Docker Desktop must be running; the task waits up to 15 minutes for it.
- The Data health page shows the last backup and warns when it is over 3 days old.
  `backup.log` in the folder says what each run did.
- `npm run backup` makes one now.

To get data back:

    npm run restore                       # the latest backup, into a new database nvr_restored
    npm run restore -- <file> <database>  # another file, or another name

A restore never changes the database in use. To switch to the restored one, put
`PGDATABASE=nvr_restored` in `.env` and start the app again. For a new PC, see the
next section.

## Moving to another computer

The external drive does not hold everything:

| What | Where it is |
| --- | --- |
| The app, the geophysics pictures (`data/geophysics`) and the backups | The external drive, D: |
| The live database: claims, companies, candidates, comments, settings | Docker's storage on C: |

The drive alone does not run the app; the latest backup on it rebuilds the database.

**On the old computer**

1. Wait until no sync is running, then stop the app with Ctrl+C.
2. Make a fresh backup: `npm run backup`. Whatever is changed after it does not move along.
3. If the old computer stays in use, stop its two daily tasks, in PowerShell:

       Unregister-ScheduledTask -TaskName 'NV Resources database backup'
       Unregister-ScheduledTask -TaskName 'NV Resources weekly sync'

**On the new computer**

1. Install Node.js 22 or later and Docker Desktop, and start Docker Desktop.
2. Connect the drive. If it is not D: there, put the folder of the backups in the file `.env`
   in the project folder, with the letter it has, for example
   `BACKUP_DIR=E:\Backups\nvr_projectgeneration`.
3. In the project folder, one after the other:

       npm install
       npm run db:up
       npm run restore

   Do not start the app before the restore: it would begin to fill an empty database.
4. Add the line `PGDATABASE=nvr_restored` to `.env`, then `npm start`.
5. Look at the candidates and companies, and at the Data health page.
6. Have Windows back up and sync here too: `npm run backup:schedule` and `npm run sync:schedule`.

Good to know:

- `npm run db:psql` opens the database `nvr`, which stays empty there. At its prompt, `\c nvr_restored` goes to the restored one.
- Use one of the two computers from then on: their databases do not stay in step. `.env` is on the drive
  as well, so on the old computer the app would look for `nvr_restored`, which is not there.
- Without the drive, the app can come from GitHub, but a backup file is still needed for the data, and
  `npm run geophysics` for the geophysics pictures.

### Why the live database stays on C:

Docker Desktop can keep its storage on another disk, but it is better left on C:, because:

- D: is a USB drive. Unplugged, or without power, while the database writes, it can damage the database.
- The disk inside the computer is faster, and the map and the sync read and write much.
- The live database and its backups are on two disks, so the loss of one does not take both.
- The setting moves the data of every Docker project, not only of this one.

A second copy of the latest backup in another place, such as cloud storage, protects against the loss of the drive.

## Hosting online (not built)

The app is made for one person on one computer. Once on a server it would need neither this computer
nor the drive. Before that, these have to be settled:

- **Login.** There is none. The app answers only to the address of its own computer, on purpose. It needs a login,
  https, and a change of that rule (`src/server.js`, `src/app.js`).
- **Database password.** There is none (`docker-compose.yml`).
- **Server.** One that is always on and runs Docker, not simple website hosting. The database is about 10 GB
  (December 2026) and the sync is heavy work.
- **Backups and schedules.** Both now rely on Windows and drive D:. They need another place and another scheduler.
- **Sources.** Test each one from the server first: some may refuse a hosting company.
- **Terms of the data.** Some sources state no licence and are noted as "used inside the app only"
  (`notes` in `meta.source`). Keep the site private, and check the terms before others may see it.
- **Several users.** Everyone would share the same candidates, settings and "New" marks.

To use the app from elsewhere alone, private remote access to this computer may be enough; the computer has to stay on.
