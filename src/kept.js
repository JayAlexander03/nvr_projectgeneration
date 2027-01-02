// Answers that take a while to work out and change only with a sync or an edit, kept in memory until then.
'use strict';

const { VERSION } = require('./data-version');

const MOST = 40; // answers, the longest unused go first
const AT_ONCE = 2; // heavy questions worked on together: the pages need the other connections

const kept = new Map(); // key -> { stamp, answer, readers, value }, the longest unused first

// The version of the tiles, and what they do not go by: the settings, and the names of companies, which an edit can change alone.
const stampOf = async (db) => (await db.query(
  `SELECT concat_ws(' ', current_database(), ${VERSION}, (SELECT md5(string_agg(key || '=' || value, E'\\n' ORDER BY key)) FROM meta.setting),
                    (SELECT max(updated_at) FROM claims.company), (SELECT count(*) FROM claims.company)) AS stamp`)).rows[0].stamp;

let running = 0;
const waiting = [];
async function inTurn(work) {
  if (running < AT_ONCE) running += 1; else await new Promise((resolve) => waiting.push(resolve));
  try {
    return await work();
  } finally {
    const next = waiting.shift();
    if (next) next(); else running -= 1;
  }
}

// The answer of `work` under `key`, which must name all it depends on. Readers of one question share it. `isHeavy`: it waits its turn, and is
// skipped when by then no reader is left (`isWanted`).
async function keep(db, key, work, { isHeavy = false, isWanted = () => true } = {}) {
  const stamp = await stampOf(db);
  const old = kept.get(key);
  if (old?.stamp === stamp) {
    kept.delete(key); // moves it to the newest end
    kept.set(key, old);
    if (old.value === undefined) old.readers.push(isWanted);
    return old.answer;
  }
  const mine = { stamp, readers: [isWanted], value: undefined };
  const drop = () => { if (kept.get(key) === mine) kept.delete(key); };
  const start = async () => {
    if (!mine.readers.some((wanted) => wanted())) { drop(); throw Object.assign(new Error('Nobody waits for this any more.'), { status: 499 }); }
    mine.value = await work();
    mine.readers = [];
    return mine.value;
  };
  kept.delete(key);
  kept.set(key, mine);
  mine.answer = isHeavy ? inTurn(start) : start();
  mine.answer.catch(drop);
  for (const first of kept.keys()) { if (kept.size <= MOST) break; kept.delete(first); }
  return mine.answer;
}

// What is kept under `key` and still holds, without waiting for it; else undefined.
async function peek(db, key) {
  const one = kept.get(key);
  return one?.value !== undefined && one.stamp === await stampOf(db) ? one.value : undefined;
}

module.exports = { keep, peek };
