// Bookkeeping shared by every sync: one at a time, each recorded in meta.sync_run.
'use strict';

const LOCK_KEY = 7205001; // arbitrary, identifies "a sync is running"

// `work(source, runId, { finish, progress })` returns { read, new, changed, closed, noShape,
// message, warnings }. Anything it throws marks the run as failed.
//
// Work that changes data in a transaction calls `await finish(result)` as its
// last step inside it, so the data and the record of the run are saved together.
// `progress(read, expected)` updates the record while the source is being read.
// Held by a whole sync process, from its first step to its last, so that two never share the work.
// 7205002 is taken: it guards edits of candidates (src/candidates.js).
const PROCESS_KEY = 7205003;

async function recordSync(db, sourceCode, work) {
  const source = (
    await db.query('SELECT code, title, url FROM meta.source WHERE code = $1 AND is_active', [sourceCode])
  ).rows[0];
  if (!source) throw new Error('no active source called ' + sourceCode);

  const locked = (await db.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
  if (!locked) throw new Error('another sync is already running');
  try {
    // Holding the lock means any run still marked as running was cut off.
    await db.query(
      `UPDATE meta.sync_run SET status = 'failed', finished_at = now(), message = 'interrupted'
        WHERE status = 'running'`
    );
    const runId = (
      await db.query('INSERT INTO meta.sync_run (source_code) VALUES ($1) RETURNING id', [sourceCode])
    ).rows[0].id;

    // Only a running record is updated, so a finished one is never overwritten.
    const finish = (result) => db.query(
      `UPDATE meta.sync_run
          SET finished_at = clock_timestamp(), status = $2, rows_read = $3, rows_new = $4,
              rows_changed = $5, rows_closed = $6, rows_no_shape = $7, message = $8
        WHERE id = $1 AND status = 'running'`,
      [runId, statusOf(result), result.read, result.new, result.changed, result.closed,
        result.noShape, messageOf(result)]
    );
    const progress = (read, expected) => db.query(
      `UPDATE meta.sync_run SET rows_read = $2, rows_expected = $3
        WHERE id = $1 AND status = 'running'`,
      [runId, read, expected]
    );
    try {
      const result = await work(source, runId, { finish, progress });
      await finish(result);
      return { ...result, runId, status: statusOf(result), message: messageOf(result) };
    } catch (err) {
      await db.query(
        `UPDATE meta.sync_run SET finished_at = now(), status = 'failed', message = $2
          WHERE id = $1 AND status = 'running'`,
        [runId, err.message]
      ).then(() => { err.recorded = true; }, () => {}); // connection lost: the next sync marks the run as interrupted
      throw err;
    }
  } finally {
    // A lost connection has already released the lock.
    await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => {});
  }
}

const statusOf = (result) => ((result.warnings || []).length > 0 ? 'warning' : 'ok');
const messageOf = (result) =>
  [result.message, ...(result.warnings || [])].filter(Boolean).join(' ') || null;

async function getSetting(db, key) {
  const row = (await db.query('SELECT value FROM meta.setting WHERE key = $1', [key])).rows[0];
  if (!row) throw new Error('missing setting ' + key);
  return row.value;
}

// The date on this PC, not the database's, which runs on UTC.
function today(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate());
}

module.exports = { recordSync, getSetting, today, LOCK_KEY, PROCESS_KEY };
