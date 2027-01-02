// Copies the USGS's MRDS mineral records into geo.mrds and geo.mrds_commodity.
//
// The source stopped being updated in 2011, so it is loaded once. It has no
// state field and its commodity table no location, so both are read whole and
// cut to the covered states here. Records just over the border are kept: they
// count for the cells near it.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { stopIfShrunk, coveredStates } = require('./stage');

const SOURCE = 'usgs_mrds';
const PAGE = 2000;
const clean = (rows) => JSON.stringify(rows).replaceAll('\\u0000', '');
const text = (value) => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());

// Names shared by unrelated places: 'Unnamed Prospect', 'Copper Occurrence', 'Unknown'. A place named after
// a person or a hill ('Preble Mine') is not one of them.
const KINDS = '(occurrence|prospect|mine|claim|pit|deposit|quarry|placer|property|location|working|adit|shaft|zone|tailing|digging)s?';
// Words that can be added to a mine's name or left out of it.
const ADDED = '( (mines?|prospects?|claims?|groups?|property|deposits?|placers?|lodes?|occurrences?))+$';
const MINERALS = '(gold|silver|copper|lead|zinc|iron|uranium|manganese|tungsten|barite|fluorite|fluorspar|mercury|antimony|gravel|sand|sand and gravel|clay|stone|limestone|gypsum|perlite|pumice|mica|mineral|mineralized|dredge|cinder|borrow|materials?|chromite|titanium|thorium|rare earth)';
const GENERIC = `(^| )(unnamed|unknown|unidentified|unk|reported|no name|noname)( |$)|^(${MINERALS} )?${KINDS}$|^${MINERALS}$`;

// SQL for a WITH clause: `usable` holds the records of `from` whose name can tell a mine, as `name`, and as `stem`
// without the added words. $1 is GENERIC and $2 is ADDED. Two records are named alike when their stems are equal.
const usableNames = (from) => `named AS (
       SELECT dep_id, grade, geom, trim(lower(regexp_replace(site_name, '[^[:alnum:]]+', ' ', 'g'))) AS name
         FROM ${from} AS n WHERE NOT is_district AND site_name IS NOT NULL
     ), usable AS MATERIALIZED (
       SELECT *, regexp_replace(name, $2, '') AS stem FROM named WHERE name !~ $1 AND regexp_replace(name, $2, '') !~ $1 AND regexp_replace(name, $2, '') <> ''
     )`;

// The same mine often has two or three records under one name, or under names
// that differ only in a word such as Mine; those must lie closer together. The fullest
// record stands (grade A before E, then the lowest number); the others point to it.
async function markDuplicates(db) {
  const metres = Number(await getSetting(db, 'mrds_duplicate_m'));
  const similar = Number(await getSetting(db, 'mrds_similar_m'));
  const { rowCount } = await db.query(
    `WITH ${usableNames('stage_mrds')}
     UPDATE stage_mrds m SET duplicate_of = best.dep_id
       FROM (SELECT DISTINCT ON (a.dep_id) a.dep_id AS twin, b.dep_id
               FROM usable a
               JOIN usable b ON b.stem = a.stem AND (coalesce(b.grade, 'Z'), b.dep_id) < (coalesce(a.grade, 'Z'), a.dep_id)
                            AND ST_DWithin(a.geom::geography, b.geom::geography, CASE WHEN a.name = b.name THEN $3::float8 ELSE $4 END)
              ORDER BY a.dep_id, coalesce(b.grade, 'Z'), b.dep_id) AS best
      WHERE best.twin = m.dep_id`,
    [GENERIC, ADDED, metres, similar]
  );
  // A repeat of a repeat points to the record kept. It ends: each step goes to a fuller record or a lower number.
  while ((await db.query(
    'UPDATE stage_mrds m SET duplicate_of = p.duplicate_of FROM stage_mrds p WHERE p.dep_id = m.duplicate_of AND p.duplicate_of IS NOT NULL'
  )).rowCount > 0);
  return rowCount;
}

// Fills in the state of every record of a temporary table and drops those that lie neither in a covered state nor near one.
async function cutToStates(db, table, states, nearDegrees) {
  await db.query('CREATE INDEX ON ' + table + ' USING gist (geom)');
  await db.query('DROP TABLE IF EXISTS pg_temp.near_state');
  await db.query('CREATE TEMP TABLE near_state AS SELECT code, ST_Subdivide(geom, 128) AS geom FROM land.state');
  await db.query('CREATE INDEX ON near_state USING gist (geom)');
  await db.query('ANALYZE near_state');
  await db.query('ANALYZE ' + table);
  await db.query(`UPDATE ${table} m SET state = s.code FROM near_state s WHERE ST_Intersects(s.geom, m.geom)`);
  await db.query(
    `DELETE FROM ${table} m WHERE NOT coalesce(m.state = ANY ($1), false)
        AND NOT EXISTS (SELECT 1 FROM near_state s WHERE s.code = ANY ($1) AND ST_DWithin(s.geom, m.geom, $2))`,
    [states, nearDegrees]
  );
  await db.query('DROP TABLE near_state');
}
const nearStates = async (db) => Number(await getSetting(db, 'nearby_km')) / 70; // in degrees: at least as far as that many km, up to 49 north

async function syncMrds(db, arcgis, { onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    if ((await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n === 0) {
      throw new Error('load the state boundaries first: npm run sync -- states');
    }
    const states = await coveredStates(db);
    const nearDegrees = await nearStates(db);
    const layers = {
      points: await arcgis.findLayer(source.url, /^MRDS$/i),
      commodities: await arcgis.findLayer(source.url, /^Commodity$/i),
    };
    const expected = (await arcgis.count(layers.points)) + (await arcgis.count(layers.commodities));
    await stopIfShrunk(db, SOURCE, expected);
    await progress(0, expected);

    await db.query('DROP TABLE IF EXISTS pg_temp.stage_mrds, pg_temp.stage_mrds_commodity');
    await db.query(
      `CREATE TEMP TABLE stage_mrds (dep_id text, site_name text, dev_status text, grade text, url text, state text,
              is_district boolean, duplicate_of text, geom geometry(Point, 4326))`
    );
    await db.query('CREATE TEMP TABLE stage_mrds_commodity (dep_id text, line integer, name text, code text, importance text)');
    let done = 0;
    const read = async (url, options, store) => {
      const r = await arcgis.readLayer(url, {
        ...options, pageSize: PAGE,
        onPage: async (features) => {
          await store(features);
          done += features.length;
          await progress(done, expected);
          onProgress(done, expected);
        },
      });
      // Nothing changes at this source, so a missing record is a failed read.
      if (r.vanished.length > 0 || r.read !== r.expected) {
        throw new Error('stopped: ' + (r.expected - r.read) + ' of ' + r.expected + ' listed records could not be read. Nothing was changed.');
      }
    };
    let unusable = 0;
    await read(layers.points, { fields: ['OBJECTID', 'DEP_ID', 'SITE_NAME', 'DEV_STAT', 'Grade', 'URL'], geometryPrecision: 6 }, async (features) => {
      const rows = features.map((f) => ({
        dep_id: text(f.properties.DEP_ID), site_name: text(f.properties.SITE_NAME), dev_status: text(f.properties.DEV_STAT),
        grade: text(f.properties.Grade), url: text(f.properties.URL), geometry: f.geometry,
      })).filter((r) => r.dep_id !== null && r.geometry !== null);
      unusable += features.length - rows.length;
      await db.query(
        `INSERT INTO stage_mrds (dep_id, site_name, dev_status, grade, url, is_district, geom)
         SELECT dep_id, site_name, dev_status, grade, url, dep_id LIKE '6%', ST_SetSRID(ST_GeomFromGeoJSON(geometry), 4326)
           FROM jsonb_to_recordset($1::jsonb) AS t (dep_id text, site_name text, dev_status text, grade text, url text, geometry jsonb)`,
        [clean(rows)]
      );
    });
    await read(layers.commodities, {
      returnGeometry: false, fields: ['OBJECTID', 'Record_ID', 'Line', 'Commodity_name', 'Commodity_code', 'Importance'],
    }, async (features) => {
      const rows = features.map(({ properties: p }) => ({
        dep_id: text(p.Record_ID), line: p.Line, name: text(p.Commodity_name), code: text(p.Commodity_code), importance: text(p.Importance),
      })).filter((r) => r.dep_id !== null && r.name !== null);
      await db.query(
        `INSERT INTO stage_mrds_commodity SELECT dep_id, coalesce(line, 0), name, coalesce(code, name), coalesce(importance, 'Unknown')
           FROM jsonb_to_recordset($1::jsonb) AS t (dep_id text, line integer, name text, code text, importance text)`,
        [clean(rows)]
      );
    });

    // Keep what lies in a covered state or near one.
    await cutToStates(db, 'stage_mrds', states, nearDegrees);
    await db.query('ANALYZE stage_mrds');
    const twins = await markDuplicates(db);

    const result = await inTransaction(db, async () => {
      const before = (await db.query('SELECT count(*)::int AS n FROM geo.mrds WHERE source_code = $1', [SOURCE])).rows[0].n;
      // Deleted, not truncated, so that the map can go on reading. The other sources of mine records keep theirs.
      const marks = require('./mines'); // here, since mines.js needs this file
      await marks.keepMarks(db, SOURCE);
      await db.query('DELETE FROM geo.mrds WHERE source_code = $1', [SOURCE]);
      const kept = await db.query(
        `INSERT INTO geo.mrds (dep_id, site_name, dev_status, grade, url, state, is_district, duplicate_of, geom, source_code)
         SELECT DISTINCT ON (dep_id) dep_id, site_name, dev_status, grade, url, state, is_district, duplicate_of, geom, $1
           FROM stage_mrds ORDER BY dep_id, grade`,
        [SOURCE]
      );
      if (kept.rowCount === 0) throw new Error('stopped: no record lies in the covered states. Nothing was changed.');
      // The source says lode or placer only in names.
      await db.query(
        `UPDATE geo.mrds SET deposit_kind = CASE WHEN p AND l THEN 'both' WHEN p THEN 'placer' ELSE 'lode' END
           FROM (SELECT dep_id AS id, site_name ~* '\\m(placers?|dredg\\w*)\\M' AS p, site_name ~* '\\mlodes?\\M' AS l FROM geo.mrds WHERE source_code = $1) AS n
          WHERE n.id = dep_id AND (p OR l) AND NOT is_district`,
        [SOURCE]
      );
      await db.query(
        `INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance)
         SELECT DISTINCT ON (c.dep_id, c.name) c.dep_id, c.line, c.name, c.code, c.importance
           FROM stage_mrds_commodity c JOIN geo.mrds m USING (dep_id) ORDER BY c.dep_id, c.name, c.line`
      );
      // Fluorine in phosphate rock is not fluorite.
      await db.query(
        `UPDATE geo.mrds_commodity c SET counts = false, why_not = 'phosphate'
           FROM geo.mrds m
          WHERE m.dep_id = c.dep_id AND m.source_code = $1 AND c.name = 'Fluorine-Fluorite' AND EXISTS (
                SELECT 1 FROM geo.mrds_commodity p WHERE p.dep_id = c.dep_id AND p.name = 'Phosphorus-Phosphates' AND p.importance = 'Primary')`,
        [SOURCE]
      );
      await marks.giveBackMarks(db);
      const tally = (
        await db.query(
          `SELECT count(*) FILTER (WHERE state = ANY ($1))::int AS inside, count(*) FILTER (WHERE is_district)::int AS districts,
                  count(*) FILTER (WHERE state = ANY ($1) AND NOT EXISTS (
                    SELECT 1 FROM land.township t WHERE ST_Intersects(t.geom, m.geom)))::int AS ungridded
             FROM geo.mrds m WHERE m.source_code = $2`,
          [states, SOURCE]
        )
      ).rows[0];
      const say = (n) => Number(n).toLocaleString('en-US');
      const merged = {
        read: done, new: Math.max(kept.rowCount - before, 0),
        message: say(tally.inside) + ' records in the covered states and ' + say(kept.rowCount - tally.inside) + ' just outside them. ' +
          say(twins) + ' repeat another record of the same mine and ' + say(tally.districts) + ' sum up a whole district; neither counts as evidence. ' +
          say(tally.ungridded) + ' lie on ground without townships.',
        warnings: unusable > 0 ? [say(unusable) + ' records had no number or no position.'] : [],
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_mrds, stage_mrds_commodity').catch(() => {});
    await db.query('ANALYZE geo.mrds').catch(() => {});
    await db.query('ANALYZE geo.mrds_commodity').catch(() => {});
    return result;
  });
}

module.exports = { syncMrds, usableNames, cutToStates, nearStates, GENERIC, ADDED };
