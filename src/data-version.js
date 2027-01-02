// Changes when a sync has finished or an edit has changed what the map draws. No imports: what keeps answers until then is read by nearly every file.
// The day is part of it: a payment is overdue from the day after it was due. So is the make of the tiles: raise it when what they
// hold changes, or a browser goes on with its own copies of before.
'use strict';

const MAKE = 3;
const VERSION = `(SELECT coalesce(max(id), 0) || '-' || (SELECT extract(epoch FROM changed_at) FROM app.score_state) || '-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-${MAKE}' FROM meta.sync_run WHERE status IN ('ok', 'warning'))`;
const dataVersion = async (db) => (await db.query(`SELECT ${VERSION} AS v`)).rows[0].v;

module.exports = { VERSION, dataVersion };
