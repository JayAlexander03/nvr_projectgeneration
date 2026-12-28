// The samples as dots of the Explorer: the place of the fluorine, and what is drawn zoomed out. Shown only.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { PLACES, NEAR_FROM, FAR_FROM, TOP } = require('../samples');

const dotSize = (zoom) => (zoom < 7 ? 12 : 8); // pixels a dot has to itself: more where the whole West is in view
const WORLD = 2 * Math.PI * 6378137; // metres around the map, in Web Mercator
const LEAST = 100; // fewer samples than this of one kind and method give no place, as in src/sync/targets.js
const RULES = 2; // raise it when the rules below change, so that the next sync works everything out again
const say = (n) => Number(n).toLocaleString('en-US');

const syncSampleDots = (db) => recordSync(db, 'sample_dots', async (source, runId, { finish }) => {
  // Samples that are read again get new numbers.
  const { last, n } = (await db.query('SELECT coalesce(max(id), 0) AS last, count(*) AS n FROM geo.sample')).rows[0];
  if (Number(n) === 0) throw new Error('load the USGS samples first: npm run sync -- geochem');
  const mark = [RULES, last, n].join(' ');
  if ((await db.query("SELECT 1 FROM meta.release WHERE source_code = 'sample_dots' AND mark = $1 AND EXISTS (SELECT 1 FROM app.sample_far)", [mark])).rowCount > 0) {
    const same = { read: Number(n), message: 'The samples have not changed since the last time.' };
    await finish(same);
    return same;
  }
  const result = await inTransaction(db, async () => {
    // Equal values share the middle of their places. One that the ranking counts, from its own median on, is never held below 50.
    await db.query(
      `WITH placed AS (
         SELECT id, 100 * (rank() OVER by_value - 1 + count(*) OVER (by_value RANGE BETWEEN CURRENT ROW AND CURRENT ROW) / 2.0) / count(*) OVER whole AS middle,
                100 * cume_dist() OVER by_value AS upto, count(*) OVER whole AS n
           FROM geo.sample WHERE f IS NOT NULL
         WINDOW whole AS (PARTITION BY medium, f_method), by_value AS (whole ORDER BY greatest(f, 0))
       )
       UPDATE geo.sample s SET f_rank = x.place
         FROM (SELECT p.id, CASE WHEN p.n >= $1 THEN greatest(p.middle, least(p.upto, 50))::real END AS place FROM placed p) x
        WHERE x.id = s.id AND s.f_rank IS DISTINCT FROM x.place`, [LEAST]);
    // The average of three places, placed again. It stays on its side of 50, where the ranking of ground draws the line.
    await db.query(
      `WITH placed AS (
         SELECT id, ree_rank, 100 * (rank() OVER by_value - 1 + count(*) OVER (by_value RANGE BETWEEN CURRENT ROW AND CURRENT ROW) / 2.0) / count(*) OVER (PARTITION BY medium) AS middle
           FROM geo.sample WHERE ree_rank IS NOT NULL WINDOW by_value AS (PARTITION BY medium ORDER BY ree_rank)
       )
       UPDATE geo.sample s SET ree_place = x.place
         FROM (SELECT id, (CASE WHEN ree_rank >= 50 THEN greatest(middle, 50) ELSE least(middle, 49.9) END)::real AS place FROM placed) x
        WHERE x.id = s.id AND s.ree_place IS DISTINCT FROM x.place`);
    await db.query('DROP TABLE IF EXISTS pg_temp.strong');
    await db.query(
      `CREATE TEMP TABLE strong ON COMMIT DROP AS
       SELECT p.id, p.medium, x.code, floor(x.place)::smallint AS place, p.geom, ST_X(ST_Transform(p.geom, 3857)) AS x, ST_Y(ST_Transform(p.geom, 3857)) AS y
         FROM geo.sample p CROSS JOIN LATERAL ${PLACES} x WHERE NOT p.corner_only AND x.place >= ${TOP}`);
    await db.query('DELETE FROM app.sample_far'); // not truncated, so that the map can go on reading
    for (let zoom = FAR_FROM; zoom < NEAR_FROM; zoom += 1) {
      const cell = (dotSize(zoom) * WORLD) / (512 * 2 ** zoom);
      await db.query(
        `INSERT INTO app.sample_far (zoom, sample_id, medium, mineral_code, place, geom)
         SELECT DISTINCT ON (code, medium, floor(x / $2::float8), floor(y / $2::float8)) $1::smallint, id, medium, code, place, geom
           FROM strong ORDER BY code, medium, floor(x / $2::float8), floor(y / $2::float8), place DESC, id`, [zoom, cell]);
    }
    const { samples, strong } = (await db.query('SELECT (SELECT count(*) FROM geo.sample WHERE NOT corner_only) AS samples, count(DISTINCT id) AS strong FROM strong')).rows[0];
    await db.query("INSERT INTO meta.release (source_code, mark) VALUES ('sample_dots', $1) ON CONFLICT (source_code) DO UPDATE SET mark = EXCLUDED.mark, loaded_at = now()", [mark]);
    const merged = { read: Number(samples), message: say(samples) + ' samples can be drawn, ' + say(strong) + ' of them in the highest tenth for one mineral or more.' };
    await finish(merged);
    return merged;
  });
  for (const table of ['geo.sample', 'app.sample_far']) await db.query('VACUUM (ANALYZE, PARALLEL 0) ' + table).catch(() => {});
  return result;
});

module.exports = { syncSampleDots };
