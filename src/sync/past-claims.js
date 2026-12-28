// Closed claims by company: who held the ground of claims that have closed, and until when. For the Explorer.
//
// Two steps. `past-claims` copies once BLM's records as the Nevada Division of Minerals published them in March 2025:
// every claim since 1976, open or closed, with its holder, sections and closing date. `past-ground` works out the
// ground from them and from the closings since, and follows every sync of the claims.
// History only: which claims are active is never read from here. Tables in db/migrations/062_closed_claims_by_company.sql.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { normalizeName, quartersOf } = require('./claimants');
const { sectionsDescribed } = require('./claims-on-grid');
const { stemSql } = require('./inferred-owners');

const YEARS = [5, 10, 20, 0]; // back from the last sync; 0 is all
const PAGE = 2000; // the most the service gives
const READERS = 4;
const TOUCHING = 0.0006; // degrees, about 60 metres: quarters of neighbouring sections do not quite meet
const SMALLEST = 5; // claims: a smaller group is on the map and in the report, but is given no outline or name
const BIT = { NE: 1, NW: 2, SW: 4, SE: 8 };
const FIELDS = ['Serial_Number', 'AdminState', 'Case_Disposition', 'Claim_Name', 'Claim_Type', 'MTRS', 'Subdivision', 'Claimant', 'Location_Date', 'Closed_Date'];
const COLUMNS = 'serial text, office text, is_closed boolean, name text, type text, mtrs text, quarters smallint, holder text, norm text, located date, closed date, lon float8, lat float8';

const say = (n) => Number(n).toLocaleString('en-US');
const stopped = (why) => new Error('stopped: ' + why + '. Nothing was changed.');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;
const bitsOf = (quarters) => quarters.reduce((sum, q) => sum | BIT[q], 0) || 15;

// BLM hides private people behind a row of X.
const isMasked = (name) => /^X{5,}$/.test(name);

// The records reach from 1872, for claims recorded late, to the day of the copy; anything else is a slip of the pen.
function dayFrom(ms, copied) {
  if (!Number.isFinite(ms)) return null;
  const day = new Date(ms).toISOString().slice(0, 10);
  return day >= '1850-01-01' && day <= copied ? day : null;
}

function rowFrom({ properties: p, geometry }, copied, norms) {
  const holder = text(p.Claimant);
  const isNamed = holder !== null && !isMasked(holder);
  if (isNamed && !norms.has(holder)) norms.set(holder, normalizeName(holder) || holder.toUpperCase());
  return {
    serial: text(p.Serial_Number), office: text(p.AdminState) ?? text(p.Serial_Number)?.slice(0, 2) ?? '', is_closed: text(p.Case_Disposition) === 'CLOSED', name: text(p.Claim_Name), type: text(p.Claim_Type), mtrs: text(p.MTRS),
    quarters: bitsOf(quartersOf(p.Subdivision)), holder: isNamed ? holder : null, norm: isNamed ? norms.get(holder) : null,
    located: dayFrom(p.Location_Date, copied), closed: dayFrom(p.Closed_Date, copied), lon: geometry?.coordinates?.[0] ?? null, lat: geometry?.coordinates?.[1] ?? null,
  };
}

// The list of all ids is too long for one reply, so pages are asked for by the number itself, and the sum is checked.
async function readAll(db, arcgis, url, { idField, expected, copied, onRead }) {
  await db.query('DROP TABLE IF EXISTS pg_temp.past_stage');
  await db.query(`CREATE TEMP TABLE past_stage (${COLUMNS})`);
  const norms = new Map();
  const names = COLUMNS.split(', ').map((c) => c.split(' ')[0]).join(', ');
  const last = Math.ceil((expected * 1.05) / PAGE); // a few numbers may be missing
  let page = 0;
  let read = 0;
  let saving = Promise.resolve();
  let failed = null;
  async function reader() {
    while (failed === null && read < expected && page < last) {
      const from = PAGE * page + 1;
      page += 1;
      const { features, partial } = await arcgis.features(url, { where: `${idField} >= ${from} AND ${idField} < ${from + PAGE}`, fields: FIELDS, geometryPrecision: 5 });
      if (partial) throw stopped('the service cut a page short');
      const save = saving.then(async () => {
        if (features.length > 0) await db.query(`INSERT INTO past_stage SELECT ${names} FROM jsonb_to_recordset($1::jsonb) AS t (${COLUMNS})`, [JSON.stringify(features.map((f) => rowFrom(f, copied, norms)))]);
        read += features.length;
        await onRead(read);
      });
      saving = save.catch(() => {}); // this reader sees the error
      await save;
    }
  }
  await Promise.all(Array.from({ length: READERS }, () => reader().catch((err) => { failed ??= err; })));
  if (failed) throw failed;
  if (read !== expected) throw stopped(say(read) + ' of ' + say(expected) + ' records were read');
  return read;
}

// Meridian, township, range and section number of every regular section, as the records write them.
async function stageGrid(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.past_grid');
  await db.query("CREATE TEMP TABLE past_grid AS SELECT substr(plss_id, 3, 12) || substr(section_id, 18, 2) AS key, section_id, state::text AS state FROM land.section WHERE length(section_id) = 20 AND length(plss_id) = 15");
  await db.query('CREATE INDEX ON past_grid (key)');
  await db.query('ANALYZE past_grid');
}

// The sections that the texts of `from` (mtrs, office, lon, lat) name, into `into` (mtrs, office, section_id): as written, then a half
// range written as a decimal, and last the section under the point the copy was given. Along a state line two sections kilometres
// apart can have one number: the one in the state of the BLM office counts, and then the one at the point.
async function findSections(db, from, into) {
  await db.query(`DROP TABLE IF EXISTS pg_temp.${into}`);
  await db.query(
    String.raw`CREATE TEMP TABLE ${into} AS
     WITH read AS (
       SELECT mtrs, office, (array_agg(lon ORDER BY lon, lat))[1] AS lon, (array_agg(lat ORDER BY lon, lat))[1] AS lat, regexp_match(mtrs, '^(\d\d) (\d{4})([NS]) (\d{4})([EW]) 0(\d\d)$') AS m
         FROM ${from} WHERE mtrs IS NOT NULL GROUP BY mtrs, office),
     found AS (
       SELECT r.*, g.section_id, g.state, 1 AS way FROM read r JOIN past_grid g ON g.key = m[1] || m[2] || m[3] || m[4] || m[5] || m[6]
       UNION ALL
       SELECT r.*, g.section_id, g.state, 2 FROM read r JOIN past_grid g ON g.key = m[1] || regexp_replace(m[2], '5$', '2') || m[3] || regexp_replace(m[4], '5$', '2') || m[5] || m[6]
        WHERE right(m[2], 1) = '5' OR right(m[4], 1) = '5'),
     -- Oregon's office also files Washington's claims.
     ranked AS (SELECT *, 2 * way + CASE WHEN state = office OR (office = 'OR' AND state = 'WA') THEN 0 ELSE 1 END AS place FROM found),
     best AS (SELECT *, count(*) OVER (PARTITION BY mtrs, office) AS several FROM (SELECT *, min(place) OVER (PARTITION BY mtrs, office) AS least FROM ranked) x WHERE place = least),
     near AS (
       SELECT b.mtrs, b.office, b.section_id, b.several = 1 OR b.lon IS NULL OR (SELECT ST_DWithin(s.geom, ST_SetSRID(ST_MakePoint(b.lon, b.lat), 4326), 0.005) FROM land.section s WHERE s.section_id = b.section_id) AS is_near FROM best b)
     SELECT mtrs, office, section_id FROM (SELECT *, bool_or(is_near) OVER (PARTITION BY mtrs, office) AS any_near FROM near) n WHERE is_near OR NOT any_near`
  );
  await db.query(`CREATE INDEX ON ${into} (mtrs, office)`);
  await db.query(`ANALYZE ${into}`);
  await db.query(
    `INSERT INTO ${into} SELECT t.mtrs, t.office, s.section_id
       FROM (SELECT mtrs, office, (array_agg(lon ORDER BY lon, lat))[1] AS lon, (array_agg(lat ORDER BY lon, lat))[1] AS lat FROM ${from} f
              WHERE lon IS NOT NULL AND NOT EXISTS (SELECT 1 FROM ${into} i WHERE i.mtrs = f.mtrs AND i.office = f.office) GROUP BY mtrs, office) t
       JOIN land.section s ON ST_Contains(s.geom, ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326))`
  );
  await db.query(`ANALYZE ${into}`);
}

const syncPastClaims = (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, 'claims_historic', async (source, runId, { finish, progress }) => {
  if (!(await db.query('SELECT EXISTS (SELECT 1 FROM land.section) AS yes')).rows[0].yes) throw stopped('the grid is not loaded yet');
  const layer = await arcgis.describe(source.url);
  const missing = FIELDS.filter((name) => !layer.fields.some((f) => f.name === name));
  if (missing.length > 0) throw stopped('the source lacks ' + missing.join(', '));
  const copied = new Date(layer.editingInfo?.dataLastEditDate ?? Date.now()).toISOString().slice(0, 10);
  const expected = await arcgis.count(source.url);
  let pages = 0;
  const read = await readAll(db, arcgis, source.url, {
    idField: layer.objectIdField ?? layer.fields.find((f) => f.type === 'esriFieldTypeOID').name, expected, copied,
    onRead: async (n) => { if (pages++ % 10 === 0 || n === expected) { await progress(n, expected); onProgress(n, expected); } },
  });
  await db.query('ANALYZE past_stage');
  await stageGrid(db);
  await findSections(db, 'past_stage', 'past_section');
  const result = await inTransaction(db, async () => {
    // What follows it is worked out by the next step.
    // Names are never emptied: the map reads them all the while, and their numbers stand in the ground already worked out.
    await db.query('TRUNCATE claims.past_place, claims.past_claim');
    await db.query('INSERT INTO claims.past_party (name_norm, name) SELECT norm, mode() WITHIN GROUP (ORDER BY holder) FROM past_stage WHERE norm IS NOT NULL GROUP BY norm ON CONFLICT (name_norm) DO UPDATE SET name = EXCLUDED.name');
    // A claim has a row for each section it touches; the holder is the same in all.
    const claims = (await db.query(
      `INSERT INTO claims.past_claim (id, serial, party_id, name, type, located, closed, was_open)
       SELECT row_number() OVER (ORDER BY s.serial), s.serial, p.id, s.name, s.type, s.located, s.closed, s.was_open
         FROM (SELECT serial, min(norm) AS norm, min(name) AS name, min(type) AS type, min(located) AS located, CASE WHEN bool_and(is_closed) THEN max(closed) END AS closed, NOT bool_and(is_closed) AS was_open
                 FROM past_stage WHERE serial IS NOT NULL GROUP BY serial) s LEFT JOIN claims.past_party p ON p.name_norm = s.norm`)).rowCount;
    await db.query('ANALYZE claims.past_claim');
    await db.query(
      `INSERT INTO claims.past_place (claim_id, section_id, quarters)
       SELECT c.id, f.section_id, bit_or(s.quarters) FROM past_stage s JOIN past_section f USING (mtrs, office) JOIN claims.past_claim c ON c.serial = s.serial GROUP BY 1, 2`);
    const tally = (await db.query(
      `SELECT count(*) FILTER (WHERE NOT was_open)::int AS closed, (count(*) - (SELECT count(DISTINCT claim_id) FROM claims.past_place))::int AS lost FROM claims.past_claim c`)).rows[0];
    const merged = { read, new: claims, message: say(claims) + ' claims, ' + say(tally.closed) + ' of them closed by ' + copied + '. ' + say(tally.lost) + ' name no section of the covered states.' };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE IF EXISTS pg_temp.past_stage, pg_temp.past_grid, pg_temp.past_section').catch(() => {});
  for (const table of ['past_party', 'past_claim', 'past_place']) await db.query('VACUUM (ANALYZE) claims.' + table).catch(() => {});
  return result;
});

// ------------------------------------------------------------------ the ground

// One quarter of a section's extent, cut to the section: close to the surveyed quarter, and called approximate where shown.
const QUARTER = (bit) => `ST_MakeEnvelope(
  CASE WHEN ${bit} IN (1, 8) THEN (x0 + x1) / 2 ELSE x0 END, CASE WHEN ${bit} IN (1, 2) THEN (y0 + y1) / 2 ELSE y0 END,
  CASE WHEN ${bit} IN (1, 8) THEN x1 ELSE (x0 + x1) / 2 END, CASE WHEN ${bit} IN (1, 2) THEN y1 ELSE (y0 + y1) / 2 END, 4326)`;

// Every claim that has ended, into `ended` (id, party_id, name, located, closed, is_loose) and its places into `ended_place`.
async function stageEnded(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.ended, pg_temp.ended_place, pg_temp.later, pg_temp.later_part, pg_temp.later_holder');
  // The holder that a later listing gave counts before that of March 2025: claims change hands.
  await db.query(
    `CREATE TEMP TABLE later_holder AS
     SELECT DISTINCT ON (h.serial_number) h.serial_number AS serial, a.is_masked, a.name_norm, a.name_raw
       FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id
      WHERE h.basis = 'source' AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = h.serial_number AND c.is_open)
      ORDER BY h.serial_number, h.last_seen DESC, a.is_masked, a.id`);
  await db.query('INSERT INTO claims.past_party (name_norm, name) SELECT name_norm, min(name_raw) FROM later_holder WHERE NOT is_masked GROUP BY name_norm ON CONFLICT DO NOTHING');
  await db.query('CREATE INDEX ON later_holder (serial)');
  await db.query('ANALYZE later_holder');
  // Of the claims in neither of BLM's lists, those a listing still has are active: they are left out.
  await db.query('DROP TABLE IF EXISTS pg_temp.still_listed');
  await db.query(`CREATE TEMP TABLE still_listed AS SELECT DISTINCT h.serial_number AS serial FROM claims.claim_holder h WHERE h.basis = 'source' AND h.is_current
      AND NOT EXISTS (SELECT 1 FROM claims.closed_claim k WHERE k.serial_number = h.serial_number) AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = h.serial_number)`);
  await db.query('CREATE INDEX ON still_listed (serial)');
  await db.query('ANALYZE still_listed');
  // Open in March 2025, not active now and not in BLM's list of closings, which begins later: closed in between.
  await db.query(
    `CREATE TEMP TABLE ended AS
     SELECT p.id, CASE WHEN l.serial IS NULL THEN p.party_id ELSE q.id END AS party_id, p.name, p.located,
            CASE WHEN NOT p.was_open THEN p.closed ELSE coalesce(k.closed_about, o.closed_seen, x.first_day - 1) END AS closed, p.was_open AND k.serial_number IS NULL AND o.closed_seen IS NULL AS is_loose
       FROM claims.past_claim p CROSS JOIN (SELECT coalesce(min(closed_about), current_date) AS first_day FROM claims.closed_claim) x
       LEFT JOIN claims.closed_claim k ON p.was_open AND k.serial_number = p.serial
       LEFT JOIN claims.claim o ON p.was_open AND o.serial_number = p.serial
       LEFT JOIN later_holder l ON p.was_open AND l.serial = p.serial LEFT JOIN claims.past_party q ON NOT l.is_masked AND q.name_norm = l.name_norm
      WHERE NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = p.serial AND c.is_open) AND NOT EXISTS (SELECT 1 FROM still_listed t WHERE t.serial = p.serial)`);
  await db.query('CREATE TEMP TABLE ended_place AS SELECT p.claim_id AS id, p.section_id, p.quarters FROM claims.past_place p JOIN ended e ON e.id = p.claim_id');
  // Claims made and closed since: numbered below nought, and placed by their land description.
  await db.query(
    `CREATE TEMP TABLE later AS
     SELECT (-row_number() OVER (ORDER BY k.serial_number))::int AS id, k.serial_number, k.claim_name, k.closed_about, k.land_description, h.location_date
       FROM claims.closed_claim k LEFT JOIN LATERAL (SELECT max(location_date) AS location_date FROM claims.claim_holder h WHERE h.serial_number = k.serial_number) h ON true
      WHERE NOT EXISTS (SELECT 1 FROM claims.past_claim p WHERE p.serial = k.serial_number) AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number AND c.is_open)`);
  await db.query(
    `INSERT INTO ended SELECT l.id, q.id, l.claim_name, l.location_date, l.closed_about, false
       FROM later l LEFT JOIN later_holder h ON h.serial = l.serial_number LEFT JOIN claims.past_party q ON NOT h.is_masked AND q.name_norm = h.name_norm`);
  const parts = (await db.query('SELECT id, left(serial_number, 2) AS office, land_description FROM later WHERE land_description IS NOT NULL')).rows
    .flatMap((r) => sectionsDescribed(r.land_description).map((s) => ({ id: r.id, office: r.office, mtrs: s.text, quarters: bitsOf(s.quarters) })));
  await db.query('CREATE TEMP TABLE later_part AS SELECT id, mtrs, office, quarters, NULL::float8 AS lon, NULL::float8 AS lat FROM jsonb_to_recordset($1::jsonb) AS t (id int, mtrs text, office text, quarters smallint)', [JSON.stringify(parts)]);
  await stageGrid(db);
  await findSections(db, 'later_part', 'later_section');
  await db.query('INSERT INTO ended_place SELECT p.id, f.section_id, bit_or(p.quarters) FROM later_part p JOIN later_section f USING (mtrs, office) GROUP BY 1, 2');
  await db.query('CREATE UNIQUE INDEX ON ended (id)');
  await db.query('ANALYZE ended');
  await db.query('ANALYZE ended_place');
}

async function stageGround(db, asOf) {
  await db.query('DROP TABLE IF EXISTS pg_temp.holding, pg_temp.cell, pg_temp.town, pg_temp.held, pg_temp.grouped');
  await db.query(
    `CREATE TEMP TABLE holding AS
     WITH each AS (SELECT p.section_id, e.party_id, e.located, e.closed, e.is_loose, ${stemSql('e.name')} AS stem FROM ended_place p JOIN ended e USING (id)),
     named AS (SELECT section_id, party_id, stem, count(*) AS n, min(located) AS located, max(closed) AS closed, max(closed) FILTER (WHERE is_loose) AS loose FROM each GROUP BY 1, 2, 3)
     SELECT section_id, party_id, sum(n)::int AS claims, min(located) AS located, max(closed) AS closed, coalesce(max(loose) = max(closed), false) AS is_loose,
            coalesce((array_agg(stem ORDER BY n DESC, stem) FILTER (WHERE stem IS NOT NULL))[1:3], '{}') AS stems
       FROM named GROUP BY 1, 2`);
  // A closing without a day is told in the report of the section and is not on the map, which is coloured by the day.
  await db.query(
    `CREATE TEMP TABLE held AS
     SELECT p.section_id, b.quarter::smallint AS quarter, e.party_id, max(e.closed) AS closed
       FROM ended_place p JOIN ended e USING (id) JOIN (VALUES (1), (2), (4), (8)) AS b (quarter) ON p.quarters & b.quarter > 0 WHERE e.closed IS NOT NULL GROUP BY 1, 2, 3`);
  await db.query('ANALYZE held');
  await db.query(
    `CREATE TEMP TABLE cell AS
     SELECT * FROM (
       SELECT h.section_id, h.quarter, h.named, h.hidden, ST_Multi(ST_CollectionExtract(ST_Intersection(s.geom, ${QUARTER('h.quarter')}), 3)) AS geom
         FROM (SELECT section_id, quarter, max(closed) FILTER (WHERE party_id IS NOT NULL) AS named, max(closed) FILTER (WHERE party_id IS NULL) AS hidden FROM held GROUP BY 1, 2) h
         JOIN (SELECT section_id, geom, ST_XMin(geom) AS x0, ST_XMax(geom) AS x1, ST_YMin(geom) AS y0, ST_YMax(geom) AS y1 FROM land.section OFFSET 0) s USING (section_id)) x
      WHERE NOT ST_IsEmpty(geom)`);
  await db.query('CREATE UNIQUE INDEX ON cell (section_id, quarter)');
  await db.query('ANALYZE cell');
  const since = YEARS.map((y) => (y === 0 ? 'closed IS NOT NULL' : `closed > $1::date - interval '${y} years'`));
  const counts = (which) => `ARRAY[${since.map((s) => `count(*) FILTER (WHERE ${s} AND ${which})`).join(', ')}]::int[]`;
  await db.query(
    `CREATE TEMP TABLE town AS
     SELECT plss_id, ${counts('party_id IS NOT NULL')} AS named, ${counts('party_id IS NULL')} AS hidden, max(closed) FILTER (WHERE party_id IS NOT NULL) AS last_named, max(closed) FILTER (WHERE party_id IS NULL) AS last_hidden
       FROM (SELECT DISTINCT s.plss_id, p.id, e.party_id, e.closed, $1::date AS day FROM ended_place p JOIN ended e USING (id) JOIN land.section s USING (section_id)) x GROUP BY plss_id`, [asOf]);
  await db.query('CREATE TEMP TABLE grouped (years smallint, party_id int, claims int, located date, closed date, geom geometry)');
  for (const [i, years] of YEARS.entries()) {
    // The quarters of one holder that touch, then how many of its claims lie in them. A claim counts where its first quarter is.
    await db.query('DROP TABLE IF EXISTS pg_temp.part');
    await db.query(
      `CREATE TEMP TABLE part AS
       SELECT h.party_id, h.section_id, h.quarter, c.geom, ST_ClusterDBSCAN(c.geom, ${TOUCHING}, 1) OVER (PARTITION BY h.party_id) AS part
         FROM held h JOIN cell c USING (section_id, quarter) WHERE h.party_id IS NOT NULL AND ${since[i].replace('closed', 'h.closed').replace('$1::date', `DATE '${asOf}'`)}`);
    await db.query('CREATE INDEX ON part (party_id, section_id)');
    await db.query('ANALYZE part');
    await db.query(
      `INSERT INTO grouped
       WITH home AS (
         SELECT DISTINCT ON (e.id) e.id, e.party_id, e.located, e.closed, t.part FROM ended e JOIN ended_place p USING (id) JOIN part t ON t.party_id = e.party_id AND t.section_id = p.section_id AND t.quarter & p.quarters > 0
          WHERE ${since[i].replace('closed', 'e.closed')} AND $1::date IS NOT NULL ORDER BY e.id, p.section_id, t.quarter),
       told AS (SELECT party_id, part, count(*)::int AS claims, min(located) AS located, max(closed) AS closed FROM home GROUP BY 1, 2 HAVING count(*) >= ${SMALLEST})
       SELECT ${years}, t.party_id, t.claims, t.located, t.closed, ST_Multi(ST_CollectionExtract(ST_MakeValid(ST_UnaryUnion(ST_Collect(p.geom), 0.00001)), 3))
         FROM told t JOIN part p USING (party_id, part) GROUP BY t.party_id, t.part, t.claims, t.located, t.closed`, [asOf]);
  }
  await db.query('DROP TABLE part');
}

const isBuilt = async (db) => (await db.query('SELECT EXISTS (SELECT 1 FROM app.past_state) AS yes')).rows[0].yes;

const syncPastGround = (db) => recordSync(db, 'past_ground', async (source, runId, { finish }) => {
  if (!(await db.query('SELECT EXISTS (SELECT 1 FROM claims.past_claim) AS yes')).rows[0].yes) throw stopped('the claims back to 1976 are not loaded yet');
  const asOf = (await db.query("SELECT to_char(coalesce((SELECT max(finished_at) FROM meta.sync_run WHERE source_code = 'blm_claims_closed' AND status IN ('ok', 'warning')), now()) AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day")).rows[0].day;
  await stageEnded(db);
  await stageGround(db, asOf);
  const result = await inTransaction(db, async () => {
    // Deleted, not truncated: the map goes on reading the old rows until the new ones are saved.
    for (const table of ['past_holding', 'past_cell', 'past_township', 'past_group']) await db.query('DELETE FROM app.' + table);
    await db.query('INSERT INTO app.past_holding SELECT section_id, party_id, claims, located, closed, is_loose, stems FROM holding');
    await db.query('INSERT INTO app.past_cell SELECT section_id, quarter, named, hidden, geom FROM cell');
    await db.query('INSERT INTO app.past_township SELECT plss_id, named, hidden, last_named, last_hidden FROM town');
    const groups = (await db.query('INSERT INTO app.past_group (years, party_id, claims, located, closed, middle, geom) SELECT years, party_id, claims, located, closed, ST_PointOnSurface(geom), geom FROM grouped WHERE NOT ST_IsEmpty(geom)')).rowCount;
    const gap = (await db.query(`INSERT INTO app.past_state (as_of, gap_from, gap_to) VALUES ($1, (SELECT max(closed) FROM claims.past_claim), (SELECT min(closed_about) - 1 FROM claims.closed_claim)) ON CONFLICT (one) DO UPDATE SET as_of = EXCLUDED.as_of, gap_from = EXCLUDED.gap_from, gap_to = EXCLUDED.gap_to
       RETURNING to_char(gap_from, 'FMMonth YYYY') AS start, to_char(coalesce(gap_to, as_of), 'FMMonth YYYY') AS stop`, [asOf])).rows[0];
    const t = (await db.query(
      `SELECT count(*)::int AS claims, count(party_id)::int AS named, count(*) FILTER (WHERE is_loose)::int AS loose, count(*) FILTER (WHERE closed IS NULL)::int AS undated, (count(*) - (SELECT count(DISTINCT id) FROM ended_place))::int AS lost,
              (SELECT count(*) FROM still_listed t JOIN claims.past_claim p ON p.serial = t.serial)::int AS listed FROM ended e`)).rows[0];
    const merged = { read: t.claims, message: say(t.claims) + ' closed claims, ' + say(t.named) + ' with a holder named, in ' + say(groups) + ' outlines. ' + say(t.loose) + ' closed between ' + gap.start + ' and ' + gap.stop + ', day not known. ' + say(t.undated) + ' have no closing date and are in the reports only. ' + say(t.listed) + ' in neither list of BLM are still in a claim listing and count as active. ' + say(t.lost) + ' could not be placed.' };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE IF EXISTS pg_temp.ended, pg_temp.ended_place, pg_temp.still_listed, pg_temp.later, pg_temp.later_part, pg_temp.later_section, pg_temp.later_holder, pg_temp.past_grid, pg_temp.holding, pg_temp.cell, pg_temp.town, pg_temp.held, pg_temp.grouped').catch(() => {});
  for (const table of ['past_holding', 'past_cell', 'past_township', 'past_group']) await db.query('VACUUM (ANALYZE) app.' + table).catch(() => {});
  return result;
});

module.exports = { syncPastClaims, syncPastGround, isBuilt, YEARS };
