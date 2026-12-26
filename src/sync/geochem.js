// Rock, sediment and soil samples of the USGS, and a figure per township.
//
// The figure is shown beside the prospectivity score, never inside it. It is
// blind: no district, mine name or mineral record is read here.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { stopIfShrunk, coveredStates, sqlList } = require('./stage');
const { markInSamples } = require('./assays');

const SOURCE = 'usgs_geochem';
const PAGE = 2000;
const LAYERS = { sediment: /^Geochem_Sediment$/i, rock: /^Geochem_Rock$/i, soil: /^Geochem_Soil$/i };

// The source's column, what turns it into parts per million, and the highest
// "less than" limit that still says something. Each is 1 to 2.6
// times the middle value found in sediment and soil. Far above that, "less than"
// fits an ordinary sample and a rich one alike.
const ELEMENTS = {
  au: { column: 'Au_ppm', times: 1, limit: 0.01 },
  ag: { column: 'Ag_ppm', times: 1, limit: 0.5 },
  cu: { column: 'Cu_ppm', times: 1, limit: 20 },
  la: { column: 'La_ppm', times: 1, limit: 50 },
  ce: { column: 'Ce_ppm', times: 1, limit: 100 },
  y: { column: 'Y_ppm', times: 1, limit: 20 },
  f: { column: 'F_pct', times: 10000, limit: 500 }, // shown as points only, never ranked
};
const RANKED = ['au', 'ag', 'cu', 'la', 'ce', 'y'];
const CODES = Object.keys(ELEMENTS);

// More minerals, for the township figure alone: only their ranks are kept, and only of sediment and soil. The
// limit is twice the middle value found. Each passed a test on 26 December 2026: squares of about 9.5 km with
// a mine record of the mineral stand higher than the others, in the eleven states together and within regions,
// by more than chance explains, with at least 40 such squares. The order is that of geo.sample.other_rank.
const ppm = (column, limit) => ({ column, times: 1, limit });
const OTHERS = {
  sb: ppm('Sb_ppm', 1.9), as: ppm('As_ppm', 13), cr: ppm('Cr_ppm', 90), li: ppm('Li_ppm', 52), w: ppm('W_ppm', 3.1), te: ppm('Te_ppm', 0.1), ta: ppm('Ta_ppm', 1.9),
  bi: ppm('Bi_ppm', 0.46), nb: ppm('Nb_ppm', 25), cd: ppm('Cd_ppm', 0.56), zn: ppm('Zn_ppm', 140), th: ppm('Th_ppm', 20), pb: ppm('Pb_ppm', 40), ni: ppm('Ni_ppm', 36),
  b: ppm('B_ppm', 52), co: ppm('Co_ppm', 20), be: ppm('Be_ppm', 3.6), sr: ppm('Sr_ppm', 500), mo: ppm('Mo_ppm', 2), sn: ppm('Sn_ppm', 4), hg: ppm('Hg_ppm', 0.1), ba: ppm('Ba_ppm', 1300),
  u: ppm('U_ppm', 6), mn: { column: 'Mn_pct', times: 10000, limit: 1200 }, fe: { column: 'Fe_pct', times: 10000, limit: 57000 },
  al: { column: 'Al_pct', times: 10000, limit: 120000 }, magnesite: { column: 'Mg_pct', times: 10000, limit: 19000 },
};
const OTHER_CODES = Object.keys(OTHERS);
// How well the finished figure tells townships with a mine record of the mineral from the others: 0.5 is chance,
// 1 is perfect. Counted on 26 December 2026; shown beside the figure, used by nothing.
const TESTED = {
  au: 0.59, ag: 0.61, cu: 0.62, ree: 0.68, sb: 0.77, as: 0.77, cr: 0.76, ta: 0.75, nb: 0.74, pb: 0.72, li: 0.72, b: 0.72, w: 0.72, zn: 0.70, be: 0.70, bi: 0.70, te: 0.70,
  th: 0.68, ni: 0.68, co: 0.68, sr: 0.67, cd: 0.67, mn: 0.66, sn: 0.65, mo: 0.65, magnesite: 0.63, fe: 0.62, ba: 0.62, al: 0.62, hg: 0.61, u: 0.59,
};
// Measured, but no higher at known mines than elsewhere; and measured, with too few known mines to tell.
const FAILED = ['v', 'ti', 'zr', 'pge', 'k'];
const UNTESTED = ['se', 're', 'rb', 'tl', 'hf', 'ga', 'sc', 'cs', 'in', 'ge'];

const SOURCES = { ...ELEMENTS, ...OTHERS };
const codesOf = (medium) => (medium === 'rock' ? CODES : [...CODES, ...OTHER_CODES]);
const methodOf = (code) => SOURCES[code].column.split('_')[0] + '_AM';
const fieldsOf = (medium) => [
  'OBJECTID', 'lab_id', 'group_id', 'nure_rec_no', 'reanalysis', 'state', 'latitude', 'longitude', 'coords_comment', 'date_collect',
  ...codesOf(medium).flatMap((code) => [SOURCES[code].column, methodOf(code), SOURCES[code].column + '_ALL']),
];

// Rows of one sample lie at one place. Where the source puts them further apart
// than this, one of them carries another sample's number and stands by itself.
const SAME_PLACE_M = 1000;
// Raise this when the rules below change, so that the next sync works everything out again.
const RULES = 3;

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => {
  const clean = value === null || value === undefined ? '' : String(value).replaceAll('\0', '').trim();
  return clean === '' ? null : clean;
};

// The USGS writes "more than 20,000" as 20000.11111, or 100.000111.
const MORE_THAN = /^(\d+)\.(1{5}|0+1{3})$/;

function reading(value, method, times) {
  const number = Number(value);
  if (text(value) === null || !Number.isFinite(number) || number === 0) return null;
  const over = number >= 1 && MORE_THAN.exec(String(number));
  return { value: (over ? Number(over[1]) : number) * times, method: text(method) ?? 'unknown', over: Boolean(over) };
}

// Every result of one element in one row. The source names one as its best, but
// often not the sharpest: "less than 0.1" gold where another method said "less
// than 0.002". The _ALL column holds them all: '-0.1, AES_AZ_P; -0.002, AA_GF_HBr'.
function readings(properties, code) {
  const { column, times } = SOURCES[code];
  const chosen = reading(properties[column], properties[methodOf(code)], times);
  const all = (text(properties[column + '_ALL']) ?? '').split(';').map((part) => {
    const comma = part.indexOf(',');
    return comma < 0 ? null : reading(part.slice(0, comma), part.slice(comma + 1), times);
  }).filter(Boolean);
  if (chosen && !all.some((r) => r.value === chosen.value && r.method === chosen.method)) all.push(chosen);
  return all;
}

// WGS84, like the rest of the database: the source's own notes say every
// position was converted to it, and the columns equal the point it draws.
function position({ longitude, latitude }) {
  const [x, y] = [longitude, latitude].map((v) => (text(v) === null ? NaN : Number(v)));
  return Math.abs(x) <= 180 && Math.abs(y) <= 90 && !(x === 0 && y === 0) ? [x, y] : [null, null];
}

async function stopIfLayerShrank(db, medium, count) {
  const percent = Number(await getSetting(db, 'sync_drop_stop_percent'));
  const last = (await db.query('SELECT rows_read FROM geo.sample_layer WHERE medium = $1', [medium])).rows[0];
  if (count === 0) throw new Error('stopped: the source returned no ' + medium + ' samples. Nothing was changed.');
  if (last && count < last.rows_read * (1 - percent / 100)) {
    throw new Error('stopped: the source has ' + say(count) + ' ' + medium + ' records, more than ' + percent + '% fewer than the ' +
      say(last.rows_read) + ' of the last load. Nothing was changed.');
  }
}

// The rows read last time, when nothing has changed since: neither the layers
// nor what the samples were worked out with.
async function unchangedRows(db, layers, basis) {
  const { rows } = await db.query('SELECT medium, edited_at, rows_read, basis FROM geo.sample_layer');
  const stored = new Map(rows.map((r) => [r.medium, r]));
  const same = layers.every(({ medium, editedAt }) => {
    const last = stored.get(medium);
    return last && editedAt && last.edited_at && last.edited_at.getTime() === editedAt.getTime() && last.basis === basis;
  });
  if (!same || (await db.query('SELECT 1 FROM geo.sample LIMIT 1')).rowCount === 0) return null;
  return rows.reduce((sum, r) => sum + r.rows_read, 0);
}

async function createStage(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_row, pg_temp.stage_result, pg_temp.stage_sample, pg_temp.sample_state');
  await db.query(
    `CREATE TEMP TABLE stage_row (row_no integer, medium text, lab text COLLATE "C", group_id text COLLATE "C", nure text COLLATE "C",
            again boolean, corner boolean, collected text, state text, lon float8, lat float8, sample text COLLATE "C")`
  );
  await db.query('CREATE TEMP TABLE stage_result (row_no integer, element text, value float8, method text, more_than boolean)');
}

// Columns travel as arrays: far lighter than JSON for millions of small results.
async function storePage(db, medium, firstRow, features) {
  const rows = [[], [], [], [], [], [], [], [], [], []];
  const results = [[], [], [], [], []];
  features.forEach(({ properties: p }, i) => {
    const [lon, lat] = position(p);
    [firstRow + i, text(p.lab_id) ?? 'object ' + p.OBJECTID, text(p.group_id), text(p.nure_rec_no), text(p.reanalysis) !== null,
      text(p.coords_comment) === 'CC', text(p.date_collect), text(p.state), lon, lat].forEach((v, k) => rows[k].push(v));
    for (const code of codesOf(medium)) {
      for (const r of readings(p, code)) [firstRow + i, code, r.value, r.method, r.over].forEach((v, k) => results[k].push(v));
    }
  });
  await db.query(
    `INSERT INTO stage_row SELECT row_no, $11, lab, group_id, nure, again, corner, collected, state, lon, lat, lab
       FROM unnest($1::int[], $2::text[], $3::text[], $4::text[], $5::boolean[], $6::boolean[], $7::text[], $8::text[], $9::float8[], $10::float8[])
         AS t (row_no, lab, group_id, nure, again, corner, collected, state, lon, lat)`,
    [...rows, medium]
  );
  await db.query('INSERT INTO stage_result SELECT * FROM unnest($1::int[], $2::text[], $3::float8[], $4::text[], $5::boolean[])', results);
}

// The row that speaks for the place: a true position before the corner of a map,
// the first analysis before later ones, the row the others are named after.
const BEST_ROW = 'corner, again, lab IS DISTINCT FROM group_id, lab, row_no';

// Several rows can hold one sample: analysed again, or stored by both old
// databases. They share a group number, a NURE number, or one through the other.
async function markRepeats(db) {
  let apart = 0;
  for (const link of ['group_id', 'nure']) {
    const { rowCount } = await db.query(
      `WITH linked AS (
         SELECT row_no, corner, lon, lat, first_value(row_no) OVER w AS best, first_value(corner) OVER w AS best_corner,
                first_value(lon) OVER w AS best_lon, first_value(lat) OVER w AS best_lat
           FROM stage_row WHERE ${link} IS NOT NULL
         WINDOW w AS (PARTITION BY medium, ${link} ORDER BY ${BEST_ROW})
       )
       UPDATE stage_row s SET ${link} = NULL FROM linked l
        WHERE l.row_no = s.row_no AND l.best <> l.row_no AND NOT l.corner AND NOT l.best_corner
          AND (l.lon, l.lat) IS DISTINCT FROM (l.best_lon, l.best_lat)
          AND ST_Distance(ST_MakePoint(l.lon, l.lat)::geography, ST_MakePoint(l.best_lon, l.best_lat)::geography) > $1`,
      [SAME_PLACE_M]
    );
    apart += rowCount;
  }
  // The lowest laboratory number spreads through every link until nothing
  // changes. It names the sample, so the name stays the same between loads.
  let changed;
  do {
    changed = 0;
    for (const link of ['group_id', 'nure']) {
      changed += (await db.query(
        `UPDATE stage_row s SET sample = m.lowest
           FROM (SELECT medium, ${link} AS link, min(sample) AS lowest FROM stage_row WHERE ${link} IS NOT NULL
                  GROUP BY medium, ${link} HAVING min(sample) <> max(sample)) AS m
          WHERE m.medium = s.medium AND m.link = s.${link} AND s.sample <> m.lowest`
      )).rowCount;
    }
  } while (changed > 0);
  return apart;
}

const usableSql = (r) => `(${r}.value > 0 OR -${r}.value <= u.top_limit)`;

// One value per sample and element, then its place among the others.
//
// The choice, best first:
//   1 found, by a method that sees down to a useful limit
//   2 "less than" a useful limit
//   3 found, by a crude method: such a method finds only the richest samples,
//     so it does not overrule a sharper one that saw nothing
//   4 "less than" a limit that says nothing, kept for show and never ranked
// Within each, a method common enough to be ranked, then the sharpest one. What a
// method can see is taken from its own "less than" values, or from the lowest
// value it found when it has hardly any.
//
// The place is counted within one medium and method, because methods differ in
// what they dissolve and see. Equal values share the middle of their places. A
// "less than" lies anywhere below its limit, so it takes the middle of all places
// up to that limit: never above 50, however poor the limit. Found values are placed
// above those whose half limit is lower.
//
// A crude method that finds nothing gives no rank of its own, but its finds are
// rich because the others found nothing: "less than" a limit at or below a find
// counts as lower than it, one with a higher limit says nothing about it and is
// left out. The middle place of the crude "less than" itself is kept apart, as
// `blank`, for the township's average: leaving it out would let the finds alone speak.
async function workOut(db, minGroup) {
  const ranks = RANKED.map((code) => `max(place) FILTER (WHERE element = '${code}' AND usable) AS ${code}_rank, max(place) FILTER (WHERE element = '${code}' AND NOT usable) AS ${code}_blank`).join(', ');
  const others = ['usable', 'NOT usable'].map((kind) => 'ARRAY[' + OTHER_CODES.map((code) => `max(place) FILTER (WHERE element = '${code}' AND ${kind})`).join(', ') + ']::real[]');
  const values = CODES.map((code) => `max(value) FILTER (WHERE element = '${code}') AS ${code}, max(method) FILTER (WHERE element = '${code}') AS ${code}_method`).join(', ');
  await db.query(
    `CREATE TEMP TABLE stage_sample AS
     WITH useful (element, top_limit) AS (
       SELECT * FROM unnest($1::text[], $2::float8[])
     ), sees AS (
       SELECT element, method, CASE WHEN count(*) FILTER (WHERE value < 0) >= 20
                THEN percentile_disc(0.5) WITHIN GROUP (ORDER BY -value) FILTER (WHERE value < 0)
                ELSE min(value) FILTER (WHERE value > 0) END AS method_limit
         FROM stage_result GROUP BY element, method
     ), common AS (
       SELECT s.medium, r.element, r.method FROM stage_result r JOIN stage_row s USING (row_no) JOIN useful u USING (element)
        WHERE ${usableSql('r')} GROUP BY 1, 2, 3 HAVING count(*) >= $3
     ), graded AS (
       SELECT s.medium, s.sample, s.corner, s.again, s.lab, s.group_id, s.row_no, r.element, r.value, r.method, r.more_than, ${usableSql('r')} AS usable,
              CASE WHEN r.value < 0 THEN -r.value ELSE coalesce(m.method_limit, 'infinity') END AS sharpness,
              CASE WHEN r.value > 0 AND m.method_limit <= u.top_limit THEN 1 WHEN r.value < 0 AND -r.value <= u.top_limit THEN 2
                   WHEN r.value > 0 THEN 3 ELSE 4 END AS tier,
              c.method IS NULL AS rare
         FROM stage_result r JOIN stage_row s USING (row_no) JOIN useful u USING (element)
         LEFT JOIN sees m ON m.element = r.element AND m.method = r.method
         LEFT JOIN common c ON c.medium = s.medium AND c.element = r.element AND c.method = r.method
     ), chosen AS (
       SELECT DISTINCT ON (medium, sample, element) medium, sample, element, value, method, more_than, usable
         FROM graded ORDER BY medium, sample, element, tier = 4, rare, tier, sharpness, ${BEST_ROW}, method, value
     ), placed AS (
       SELECT *, CASE WHEN ranked < $3 THEN NULL
                      WHEN NOT usable THEN 100 * ((ranked_to + blank_to) / 2.0) / (ranked + blank_to)
                      WHEN value < 0 THEN 100 * (ranked_to / 2.0) / ranked
                      ELSE 100 * (blank_to + rank() OVER by_value - 1 + count(*) OVER (by_value RANGE BETWEEN CURRENT ROW AND CURRENT ROW) / 2.0)
                               / (ranked + blank_to) END AS place
         FROM (SELECT *, count(*) FILTER (WHERE usable) OVER whole AS ranked,
                      count(*) FILTER (WHERE usable) OVER up_to AS ranked_to, count(*) FILTER (WHERE NOT usable) OVER up_to AS blank_to
                 FROM chosen WINDOW whole AS (PARTITION BY medium, element, method), up_to AS (whole ORDER BY abs(value))) c
       WINDOW by_value AS (PARTITION BY medium, element, method, usable ORDER BY CASE WHEN value < 0 THEN -value / 2 ELSE value END)
     ), wide AS (
       SELECT medium, sample, ${values}, ${ranks}, ${others[0]} AS other_rank, ${others[1]} AS other_blank,
              array_agg(element ORDER BY element) FILTER (WHERE more_than AND element = ANY ($4)) AS more_than
         FROM placed GROUP BY medium, sample
     ), place AS (
       SELECT DISTINCT ON (medium, sample) medium, sample, corner, collected, lon, lat
         FROM stage_row ORDER BY medium, sample, lon IS NULL, ${BEST_ROW}
     )
     SELECT p.medium, p.sample, p.corner, p.collected, NULL::text AS state, ${CODES.map((c) => `w.${c}, w.${c}_method`).join(', ')},
            coalesce(w.more_than, '{}') AS more_than, w.au_rank, w.ag_rank, w.cu_rank, (w.la_rank + w.ce_rank + w.y_rank) / 3 AS ree_rank,
            w.au_blank, w.ag_blank, w.cu_blank, CASE WHEN w.la_rank + w.ce_rank + w.y_rank IS NULL
              THEN (coalesce(w.la_rank, w.la_blank) + coalesce(w.ce_rank, w.ce_blank) + coalesce(w.y_rank, w.y_blank)) / 3 END AS ree_blank,
            CASE WHEN p.medium <> 'rock' THEN w.other_rank END AS other_rank, CASE WHEN p.medium <> 'rock' THEN w.other_blank END AS other_blank,
            ST_SetSRID(ST_MakePoint(p.lon, p.lat), 4326)::geometry(Point, 4326) AS geom
       FROM place p LEFT JOIN wide w USING (medium, sample)`,
    [Object.keys(SOURCES), Object.values(SOURCES).map((s) => s.limit), minGroup, CODES]
  );
}

// The state a sample lies in decides, not the one the source names.
async function placeInStates(db, states) {
  await db.query('CREATE TEMP TABLE sample_state AS SELECT code, ST_Subdivide(geom, 128) AS geom FROM land.state WHERE code = ANY ($1)', [states]);
  await db.query('CREATE INDEX ON sample_state USING gist (geom)');
  await db.query('ANALYZE sample_state');
  await db.query('ANALYZE stage_sample');
  await db.query(
    `UPDATE stage_sample s SET state = f.code
       FROM (SELECT p.ctid AS at, min(a.code) AS code FROM stage_sample p JOIN sample_state a ON ST_Intersects(a.geom, p.geom) GROUP BY p.ctid) AS f
      WHERE f.at = s.ctid`
  );
}

async function readSamples(db, arcgis, { layers, where, expected, progress, onProgress }) {
  let done = 0;
  for (const { url, medium, count } of layers) {
    const r = await arcgis.readLayer(url, {
      where, fields: fieldsOf(medium), returnGeometry: false, pageSize: PAGE,
      onPage: async (features) => {
        await storePage(db, medium, done, features);
        done += features.length;
        await progress(done, expected);
        onProgress(done, expected);
      },
    });
    if (r.vanished.length > 0 || r.read !== r.expected) {
      throw new Error('stopped: ' + say(r.expected - r.read) + ' of ' + say(r.expected) + ' listed ' + medium + ' records could not be read. Nothing was changed.');
    }
    if (r.read < count) {
      throw new Error('stopped: the source listed only ' + say(r.read) + ' of its ' + say(count) + ' ' + medium + ' records. Nothing was changed.');
    }
  }
  return done;
}

const COLUMNS = ['medium', 'state', 'collected', ...CODES.flatMap((c) => [c, c + '_method']), 'more_than', ...['au', 'ag', 'cu', 'ree'].flatMap((c) => [c + '_rank', c + '_blank']), 'other_rank', 'other_blank', 'geom'].join(', ');

function syncGeochem(db, arcgis, { onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    const states = await coveredStates(db);
    const known = (await db.query('SELECT count(*)::int AS n FROM land.state WHERE code = ANY ($1)', [states])).rows[0].n;
    if (known < states.length) throw new Error('load the state boundaries first: npm run sync -- states');
    const minGroup = Number(await getSetting(db, 'geochem_min_group'));
    const basis = JSON.stringify({ rules: RULES, states: [...states].sort(), minGroup });

    const layers = [];
    for (const [medium, name] of Object.entries(LAYERS)) {
      const url = await arcgis.findLayer(source.url, name);
      // Asked before reading: a change made meanwhile is then seen next time.
      const edited = ((await arcgis.describe(url)).editingInfo || {}).lastEditDate;
      layers.push({ medium, url, editedAt: edited ? new Date(edited) : null });
    }
    const earlier = await unchangedRows(db, layers, basis);
    if (earlier !== null) {
      const same = { read: earlier, new: 0, message: 'The USGS has changed nothing since the last load, so the samples were not read again.' };
      await finish(same);
      return same;
    }

    const where = 'state IN ' + sqlList(states);
    for (const layer of layers) {
      layer.count = await arcgis.count(layer.url, where);
      await stopIfLayerShrank(db, layer.medium, layer.count);
    }
    const expected = layers.reduce((sum, l) => sum + l.count, 0);
    await stopIfShrunk(db, SOURCE, expected);
    await progress(0, expected);

    try {
      await db.query("SET work_mem = '64MB'"); // millions of small rows are sorted; the default writes them all to disk
      await createStage(db);
      const read = await readSamples(db, arcgis, { layers, where, expected, progress, onProgress });
      const found = new Set((await db.query('SELECT DISTINCT state FROM stage_row')).rows.map((r) => r.state));
      const absent = states.filter((s) => !found.has(s));
      if (absent.length > 0) throw new Error('stopped: the source has nothing for ' + absent.join(', ') + '. Nothing was changed.');
      await db.query('ANALYZE stage_row');
      await db.query('ANALYZE stage_result');
      const noShape = (await db.query('SELECT count(*)::int AS n FROM stage_row WHERE lon IS NULL')).rows[0].n;
      const apart = await markRepeats(db);
      await db.query('ANALYZE stage_row');
      await workOut(db, minGroup);
      await placeInStates(db, states);
      return await store(db, { read, noShape, apart, layers, basis, finish });
    } finally {
      await db.query('DROP TABLE IF EXISTS pg_temp.stage_row, pg_temp.stage_result, pg_temp.stage_sample, pg_temp.sample_state').catch(() => {});
      await db.query('RESET work_mem').catch(() => {});
    }
  });
}

async function store(db, { read, noShape, apart, layers, basis, finish }) {
  const result = await inTransaction(db, async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM geo.sample')).rows[0].n;
    // Deleted, not truncated, so that the map can go on reading.
    await db.query('DELETE FROM geo.sample');
    const kept = await db.query(
      `INSERT INTO geo.sample (sample_key, corner_only, ${COLUMNS})
       SELECT medium || ':' || sample, corner, ${COLUMNS} FROM stage_sample WHERE state IS NOT NULL ORDER BY medium, sample`
    );
    if (kept.rowCount === 0) throw new Error('stopped: no sample lies in the covered states. Nothing was changed.');
    await db.query('DELETE FROM geo.sample_layer');
    for (const l of layers) {
      await db.query('INSERT INTO geo.sample_layer (medium, edited_at, rows_read, basis) VALUES ($1, $2, $3, $4)', [l.medium, l.editedAt, l.count, basis]);
    }
    await markInSamples(db); // which analyses beside the scores are among these samples
    const tally = (
      await db.query(
        `SELECT count(*)::int AS samples, count(*) FILTER (WHERE geom IS NULL)::int AS nowhere,
                count(*) FILTER (WHERE geom IS NOT NULL AND state IS NULL)::int AS outside,
                count(*) FILTER (WHERE state IS NOT NULL AND corner)::int AS corners FROM stage_sample`
      )
    ).rows[0];
    const merged = {
      read, noShape, new: before === 0 ? undefined : Math.max(kept.rowCount - before, 0),
      message: say(kept.rowCount) + ' samples; ' + say(read - tally.samples) + ' records repeat another analysis of one of them. ' +
        say(tally.outside) + ' samples lie outside the covered states and were left out. ' +
        say(tally.corners) + ' are only placed at the corner of a map sheet and do not count for townships.' +
        (apart > 0 ? ' ' + say(apart) + ' links between records more than 1 km apart were not trusted.' : ''),
      warnings: tally.nowhere > 0 ? [say(tally.nowhere) + ' samples have no position and were left out.'] : [],
    };
    await finish(merged);
    return merged;
  });
  await db.query('VACUUM (ANALYZE) geo.sample').catch(() => {}); // frees the rows just replaced
  return result;
}

// ------------------------------------------------------------ townships

const FIGURES = ['au', 'ag', 'cu', 'ree'];
const TOP = 90; // the highest tenth

// Rock never counts here: rocks were picked up mostly where someone already saw
// ore. A place sampled many times counts once, so that a dense survey of
// one creek does not speak for the whole township. A place where only a crude
// method was used and found nothing enters the average at its middle place, about
// 50, but does not count towards the number of places a figure needs.
function syncTownshipGeochem(db) {
  return recordSync(db, 'township_geochem', async (source, runId, { finish }) => {
    const input = (
      await db.query('SELECT EXISTS (SELECT 1 FROM geo.sample) AS samples, EXISTS (SELECT 1 FROM land.township) AS grid')
    ).rows[0];
    if (!input.grid) throw new Error('load the grid first: npm run sync -- grid');
    if (!input.samples) throw new Error('load the USGS samples first: npm run sync -- geochem');
    const minSites = Number(await getSetting(db, 'geochem_min_sites'));
    const result = await inTransaction(db, async () => {
      await db.query('DELETE FROM app.township_geochem');
      const stored = await db.query(
        `INSERT INTO app.township_geochem (plss_id, commodity_code, sites, blank_sites, score, top_share)
         WITH ranked AS (
           SELECT t.plss_id, round(ST_X(s.geom)::numeric, 4) AS x, round(ST_Y(s.geom)::numeric, 4) AS y, ${FIGURES.map((c) => 's.' + c + '_rank, s.' + c + '_blank').join(', ')}, s.other_rank, s.other_blank
             FROM geo.sample s JOIN land.township t ON ST_Intersects(t.geom, s.geom)
            WHERE s.medium IN ('sediment', 'soil') AND NOT s.corner_only
         ), site AS (
           SELECT r.plss_id, v.code, r.x, r.y, avg(coalesce(v.rank, v.blank)) AS place, count(v.rank) > 0 AS usable
             FROM ranked r CROSS JOIN LATERAL (SELECT * FROM (VALUES ${FIGURES.map((c) => `('${c}', r.${c}_rank, r.${c}_blank)`).join(', ')}) AS b
              UNION ALL SELECT * FROM unnest($3::text[], r.other_rank, r.other_blank)) AS v (code, rank, blank)
            WHERE coalesce(v.rank, v.blank) IS NOT NULL GROUP BY r.plss_id, v.code, r.x, r.y
         )
         SELECT plss_id, code, count(*) FILTER (WHERE usable), count(*) FILTER (WHERE NOT usable), CASE WHEN count(*) FILTER (WHERE usable) >= $1 THEN avg(place) END, 100.0 * count(*) FILTER (WHERE place >= $2) / count(*)
           FROM site GROUP BY plss_id, code HAVING bool_or(usable)`,
        [minSites, TOP, OTHER_CODES]
      );
      const counts = (
        await db.query(
          `SELECT c.name, count(g.score)::int AS n FROM app.commodity_shown c LEFT JOIN app.township_geochem g ON g.commodity_code = c.code
            WHERE c.code = ANY ($1) GROUP BY c.code, c.name ORDER BY c.name`,
          [[...FIGURES, ...OTHER_CODES]]
        )
      ).rows;
      const merged = {
        read: stored.rowCount,
        message: 'Townships with a figure: ' + counts.map((r) => r.name.toLowerCase() + ' ' + say(r.n)).join(', ') +
          '. Figures are kept for ' + (FIGURES.length + OTHER_CODES.length) + ' minerals in all. The other townships have fewer than ' + minSites + ' sampled places.',
      };
      await finish(merged);
      return merged;
    });
    await db.query('VACUUM (ANALYZE) app.township_geochem').catch(() => {});
    return result;
  });
}

module.exports = { syncGeochem, syncTownshipGeochem, TESTED, FAILED, UNTESTED };
