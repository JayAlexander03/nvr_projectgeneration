// Federal minerals where BLM publishes no map of them: NV, AZ, CA and ID (owner, 29 December 2026).
//
// A land patent says which rights the United States kept. BLM's status records hold that, one row per patent
// and section but without an outline; BLM's map of land cases has the outline of each patent. Joined on the
// serial number they show where all minerals were kept. Checked against BLM's own maps of the other states: HANDOFF.md.
//
// Only patents whose minerals can be claimed are read: stock-raising homesteads (43 USC 299) and private exchanges
// under the Taylor Act (43 CFR 3811.2-9). Small tracts, recreation leases and FLPMA sales and exchanges stay closed.
'use strict';

const { getSetting } = require('./run');
const { stageLayer, takenOverNote } = require('./stage');

const CASES = 'https://nlsdbpubgis.blm.gov/arcgis/rest/services/Land_Tenure/Land_Tenure_Case/MapServer/0';
const KINDS = { 251104: 'HOMESTEAD', 222001: 'EXCHANGE' };
const SALES = ['272000', '272004', '272005', '272011', '278003']; // sales of minerals, or of land with them
const DONE = ['Authorized', 'Status Record', 'Interim'];          // not pending, and not closed without a sale
const RECORD_FIELDS = ['LEGACY_SERIAL_NUMBER', 'BLM_Product_Code', 'US_RIGHTS'];
// BLM's own mark for how an outline was placed, the number at the start of QLTY. Of 61,168 patents compared with BLM's mineral maps,
// 98% of the others lay on federal minerals for nine tenths or more, and of these only 28%.
const ROUGH = "substring(s.props->>'QLTY' from '^\\d+')::int BETWEEN 7 AND 14";
const GRID = '1e-9'; // as the overlays of ./scores.js: without it PostGIS can lose a shape that only grazes another

const quoted = (list) => '(' + list.map((x) => "'" + x + "'").join(', ') + ')';
const casesOf = (state, types, more = '') => `GEO_STATE = '${state}' AND CSE_TYPE_NR IN ${quoted(types)}${more}`;
const patentsOf = (state) => casesOf(state, Object.keys(KINDS));
const serial = (value) => `regexp_replace(${value}, '\\s', '', 'g')`; // the two services space it differently
const area = (g) => `ST_CollectionExtract(${g}, 3)`;

// What each patent kept, by serial number: true, false, or null where the records of one patent differ or call it complex.
async function readRecords(db, arcgis, url) {
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_reserved');
  await db.query('CREATE TEMP TABLE stage_reserved (serial text, type text, rights text)');
  const { expected, read, vanished } = await arcgis.readLayer(url, {
    where: `DOCUMENT_CATEGORY = 'PATENT' AND BLM_Product_Code IN ${quoted(Object.keys(KINDS))}`,
    fields: RECORD_FIELDS, returnGeometry: false, plainTable: true,
    onPage: (features) => db.query(
      `INSERT INTO stage_reserved SELECT ${serial('x."LEGACY_SERIAL_NUMBER"')}, x."BLM_Product_Code", coalesce(x."US_RIGHTS", '')
         FROM jsonb_to_recordset($1::jsonb) AS x ("LEGACY_SERIAL_NUMBER" text, "BLM_Product_Code" text, "US_RIGHTS" text)`,
      [JSON.stringify(features.map((f) => f.properties)).replaceAll('\\u0000', '')]
    ),
  });
  if (vanished.length > 0 || read !== expected) {
    throw new Error('stopped: ' + (expected - read) + ' of ' + expected + ' listed records could not be read. Nothing was changed.');
  }
  const { kept } = (await db.query("SELECT count(DISTINCT serial)::int AS kept FROM stage_reserved WHERE rights LIKE '%ALL MINERALS%'")).rows[0];
  if (kept === 0) throw new Error('stopped: the records name no patent that kept all minerals. Nothing was changed.');
  return kept;
}

// Turns the staged outlines of all patents (./mineral-estate.js) into the ground whose minerals were kept, with a code for each.
// Returns what it found and what to say about it.
async function keepReserved(db, arcgis, { state, records, code }) {
  const kept = await readRecords(db, arcgis, records);
  const sales = casesOf(state, SALES, ` AND CSE_DISP IN ${quoted(DONE)}`);
  const counted = await arcgis.count(CASES, sales);
  const { noShape } = await stageLayer(db, arcgis, { table: 'stage_mineral_sold', url: CASES, counted, parts: [sales], fields: ['CSE_TYPE_NR'], pageSize: 500, geometryPrecision: 7, asParts: true });
  await db.query('CREATE INDEX ON pg_temp.stage_mineral_sold USING gist (geom)');
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_mineral_kept');
  await db.query(
    `CREATE TEMP TABLE stage_mineral_kept AS
     WITH reserved AS (
       SELECT serial, type, bool_and(rights LIKE '%ALL MINERALS%' AND rights NOT LIKE '%COMPLEX%') AS plain
         FROM stage_reserved GROUP BY 1, 2 HAVING bool_or(rights LIKE '%ALL MINERALS%')
     ), patent AS MATERIALIZED (
       SELECT s.object_id, ${serial("s.props->>'LEG_CSE_NR'")} AS serial, s.geom,
              CASE WHEN NOT r.plain THEN 'COMPLEX' WHEN ${ROUGH} THEN 'ROUGH' ${Object.entries(KINDS).map(([type, code]) => `WHEN r.type = '${type}' THEN '${code}'`).join(' ')} END AS code
         FROM stage_mineral s JOIN reserved r ON r.serial = ${serial("s.props->>'LEG_CSE_NR'")} AND r.type = s.props->>'CSE_TYPE_NR' WHERE s.geom IS NOT NULL
     ), sold AS MATERIALIZED (
       SELECT p.object_id, p.geom AS of, ST_Union(x.geom, ${GRID}) AS g FROM patent p JOIN stage_mineral_sold x ON ST_Intersects(x.geom, p.geom) GROUP BY 1, 2
     )
     SELECT p.object_id, p.serial, cut.code, cut.geom
       FROM patent p LEFT JOIN sold ON sold.object_id = p.object_id AND sold.of = p.geom
      CROSS JOIN LATERAL (
        SELECT p.code, CASE WHEN sold.g IS NULL THEN p.geom ELSE ${area(`ST_Difference(p.geom, sold.g, ${GRID})`)} END AS geom
        UNION ALL SELECT 'SOLD', ${area(`ST_Intersection(p.geom, sold.g, ${GRID})`)} WHERE sold.g IS NOT NULL) AS cut
      WHERE NOT ST_IsEmpty(cut.geom)`
  );
  const { found } = (await db.query('SELECT count(DISTINCT serial)::int AS found FROM stage_mineral_kept')).rows[0];
  await db.query('DELETE FROM stage_mineral');
  await db.query(`INSERT INTO stage_mineral (object_id, props, geom) SELECT object_id, jsonb_build_object('CODE', code), ST_Multi(geom) FROM stage_mineral_kept`);
  await db.query('DROP TABLE pg_temp.stage_mineral_kept, pg_temp.stage_reserved, pg_temp.stage_mineral_sold');
  // Ground sold since would read as federal again if the sales did not come through, and a shortened copy of the records would empty the map.
  const last = (await db.query('SELECT patents, sales FROM land.mineral_load WHERE source_code = $1', [code])).rows[0];
  const percent = Number(await getSetting(db, 'sync_drop_stop_percent'));
  const sold = counted - noShape;
  for (const [now, before, what] of [[found, last?.patents, 'patents that kept all minerals'], [sold, last?.sales, 'sales of minerals']]) {
    // With far fewer outlines, which the owner took over, come fewer patents; fewer sales stay a fault.
    if (before && now < before * (1 - percent / 100) && !(what.startsWith('patents') && takenOverNote(code))) throw new Error('stopped: only ' + now + ' ' + what + ', more than ' + percent + '% fewer than the ' + before + ' of the last sync. Nothing was changed.');
  }
  if (sold === 0) throw new Error('stopped: BLM lists no sale of minerals with an outline. Nothing was changed.');
  // An answer without most of the outlines would empty the map and look like a good copy.
  if (found < kept / 2) throw new Error('stopped: BLM has an outline of only ' + found + ' of ' + kept + ' patents that kept all minerals. Nothing was changed.');
  const about = ' From ' + found.toLocaleString('en-US') + ' patents that kept all minerals' + (found < kept ? '; ' + (kept - found).toLocaleString('en-US') + ' more have no outline' : '') + '. Sales of minerals cut out: ' + sold.toLocaleString('en-US') + (noShape > 0 ? ', and without an outline: ' + noShape : '') + '.';
  return { about, patents: found, sales: sold };
}

module.exports = { CASES, patentsOf, keepReserved };
