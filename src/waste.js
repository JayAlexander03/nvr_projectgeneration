// The Mine waste view of the Explorer: the largest piles in view, and what lies on a section. Read from the local database only.
'use strict';

const { NM } = require('./sync/waste');

const refuse = (message) => Object.assign(new Error(message), { status: 400 });
const MOST = 20;
const KINDS = ['tailings', 'dump', 'leach', 'slag', 'other'];
const SIZES = [0, 1, 5, 20]; // acres
const day = (column) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD')`;

// The commodities on show that a pile `w` can be about, as { c_au: true }: those a record within a kilometre names, or the inventory, for
// the pile itself or for one that repeats it. Placers count here, unlike in the rankings: dredge tailings are what a gold placer left.
// Traces and the fluorine of phosphate do not.
const HOLDS = (w) => `(SELECT jsonb_object_agg('c_' || c.code, true) FROM app.commodity_shown c JOIN LATERAL (
    SELECT array_agg(x.name) AS names FROM app.waste_record r JOIN geo.mrds_commodity x USING (dep_id) WHERE r.waste_id = ${w}.id AND (x.counts OR x.why_not = 'placer')) n ON true
  WHERE c.mrds_aliases && n.names OR c.code = ANY (${w}.minerals) OR EXISTS (SELECT 1 FROM geo.mine_waste o WHERE o.repeat_of = ${w}.id AND c.code = ANY (o.minerals)))`;
// What may close the ground of a pile although it counts as open: 'closes', or 'closes_nonmetallic' where it stays open to metals; else null.
const DOUBT = (w) => `(SELECT min(x.effect) FROM (
    SELECT p.plat_effect AS effect FROM land.withdrawal p WHERE p.is_current AND p.effect = 'open' AND p.plat_note IS NOT NULL AND ST_Intersects(p.geom, ${w}.geom)
    UNION ALL SELECT 'closes' FROM land.designation d WHERE d.plat_note IS NOT NULL AND ST_Intersects(d.geom, ${w}.geom)) x)`;
// The name of a pile: its own, or that of the same pile in another list.
const NAMED = (w) => `coalesce(${w}.name, (SELECT o.name FROM geo.mine_waste o WHERE o.repeat_of = ${w}.id AND o.name IS NOT NULL ORDER BY o.source_code, o.id LIMIT 1))`;

async function readWasteSetup(db) {
  const { rows } = await db.query(
    `SELECT count(*) FILTER (WHERE repeat_of IS NULL)::int AS all, count(*) FILTER (WHERE repeat_of IS NULL AND ground <> 'none')::int AS open,
            (SELECT ${day('max(finished_at)')} FROM meta.sync_run WHERE source_code = 'waste_shapes' AND status IN ('ok', 'warning')) AS "copiedOn" FROM geo.mine_waste`);
  return { built: rows[0].all > 0, ...rows[0], sizes: SIZES };
}

// ?box=west,south,east,north&metal=1, narrowed by &kind=, &least= acres, &near= commodity; &all=1 takes those on other ground too.
async function readWaste(db, query) {
  const box = String(query.box ?? '').split(',').map(Number);
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[0] >= box[2] || box[1] >= box[3]) throw refuse('That is not a part of the map.');
  const kind = query.kind || null;
  const least = Number(query.least ?? 0);
  const near = query.near || null;
  if (kind !== null && !KINDS.includes(kind)) throw refuse('There is no such kind of waste.');
  if (!SIZES.includes(least)) throw refuse('That is not a size the map offers.');
  if (near !== null && !/^[a-z]{1,20}$/.test(near)) throw refuse('There is no such commodity.');
  const nm = query.metal === '1' ? '' : '_nm';
  const { rows } = await db.query(
    `WITH seen AS MATERIALIZED (
       SELECT w.*, w.ground${nm} AS lies, w.free${nm} AS clear, w.partly${nm} AS shared FROM geo.mine_waste w
        WHERE w.repeat_of IS NULL AND w.at && ST_MakeEnvelope($1, $2, $3, $4, 4326) AND ($5::text IS NULL OR w.kind = $5)
          AND ($6::text IS NULL OR coalesce(${HOLDS('w')} ? ('c_' || $6), false))
     ), sized AS (SELECT * FROM seen WHERE $7::int = 0 OR acres >= $7), shown AS (SELECT * FROM sized WHERE $8::bool OR lies <> 'none')
     SELECT (SELECT count(*)::int FROM shown) AS total, (SELECT count(*)::int FROM shown WHERE lies = 'free') AS free, (SELECT count(*)::int FROM shown WHERE lies = 'partly') AS partly,
            (SELECT count(*)::int FROM seen WHERE $7::int > 0 AND acres IS NULL AND ($8::bool OR lies <> 'none')) AS "noSize",
            (SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.nr), '[]') FROM (
               SELECT row_number() OVER (ORDER BY clear DESC, shared DESC, acres DESC NULLS LAST, id) AS nr, id, kind, type, ${NAMED('s')} AS name, state, county, lies AS ground, acres, clear AS free, shared AS partly, CASE WHEN lies <> 'none' THEN ${DOUBT('s')} END AS doubt,
                      ST_X(at) AS lon, ST_Y(at) AS lat FROM shown s ORDER BY nr LIMIT ${MOST}) x) AS list`,
    [...box, kind, near, least, query.all === '1']);
  return { ...rows[0], list: rows[0].list.map(({ nr, ...r }) => r) };
}

// The waste on a section, or within 150 m of a point where there is none, the one pointed at first. `area`: SQL of that ground. `here`: the
// acres of the pile on the section itself, and of those on open ground; the other figures are of the whole pile.
// `parts`: what the report itself found open on a quarter, whose own claims can have used up what the section still has.
async function wasteAt(db, { area, clicked, argsWithPoint, isSection, parts = null }) {
  const acres = (g) => `ST_Area(${g}::geography) / 4046.8564224`;
  const on = (part, geom) => `coalesce(sum(${acres(`ST_Intersection(c.g, ${geom}, 1e-9)`)}) FILTER (WHERE o.part = '${part}'), 0)`;
  const here = !isSection ? 'NULL::jsonb' : `CASE WHEN w.acres IS NOT NULL THEN (
      SELECT jsonb_build_object('acres', ${acres('c.g')}, 'free', ${on('free', 'o.geom')}, 'partly', ${on('partly', 'o.geom')}, 'freeNm', ${on('free', NM)}, 'partlyNm', ${on('partly', NM)})
        FROM (SELECT ST_CollectionExtract(ST_Intersection(w.geom, a.geom, 1e-9), 3) AS g) c LEFT JOIN app.section_open o ON o.geom && c.g AND ST_Intersects(o.geom, c.g) GROUP BY c.g) END`;
  const record = "jsonb_build_object('name', coalesce(m.site_name, m.dep_id), 'url', m.url, 'km', r.km, 'commodities', coalesce(m.all_commodities, (SELECT string_agg(x.name, ', ' ORDER BY x.line, x.name) FROM geo.mrds_commodity x WHERE x.dep_id = m.dep_id)))";
  const { rows } = await db.query(
    `SELECT w.id, w.kind, w.type, ${NAMED('w')} AS name, w.county, w.map_name AS "mapName", w.map_year AS "mapYear", w.acres, w.free, w.partly, w.free_nm AS "freeNm", w.partly_nm AS "partlyNm", w.ground, w.ground_nm AS "groundNm",
            ST_DWithin(w.geom::geography, (${clicked})::geography, 30) AS "atPoint", ${here} AS here, CASE WHEN w.ground <> 'none' OR w.ground_nm <> 'none' OR w.free + w.partly > 0 THEN ${DOUBT('w')} END AS doubt,
            CASE WHEN w.source_code <> 'waste_inventory' THEN w.remarks END AS remarks, (SELECT title FROM meta.source WHERE code = w.source_code) AS source,
            (SELECT coalesce(jsonb_agg(jsonb_build_object('name', i.name, 'type', i.type, 'mine', i.mine, 'district', i.district, 'commodity', i.commodity, 'manager', i.manager, 'reclaimed', i.reclaimed, 'superfund', i.superfund, 'remarks', i.remarks, 'sources', i.sources) ORDER BY i.name, i.id), '[]')
               FROM geo.mine_waste i WHERE (i.id = w.id OR i.repeat_of = w.id) AND i.source_code = 'waste_inventory') AS inventory,
            (SELECT ${record} FROM app.waste_record r JOIN geo.mrds m USING (dep_id) WHERE r.waste_id = w.id ORDER BY r.km, r.dep_id LIMIT 1) AS near,
            -- By commodity, the nearest that names it, by the rule of HOLDS: why the pile passes the choice of a commodity.
            (SELECT jsonb_object_agg(c.code, n.found) FROM app.commodity_shown c CROSS JOIN LATERAL (
               SELECT ${record} AS found FROM app.waste_record r JOIN geo.mrds m USING (dep_id)
                WHERE r.waste_id = w.id AND EXISTS (SELECT 1 FROM geo.mrds_commodity x WHERE x.dep_id = r.dep_id AND x.name = ANY (c.mrds_aliases) AND (x.counts OR x.why_not = 'placer')) ORDER BY r.km, r.dep_id LIMIT 1) n) AS naming
       FROM geo.mine_waste w CROSS JOIN (SELECT ${area} AS geom) a
      WHERE w.repeat_of IS NULL AND w.geom && ST_Expand(a.geom, 0.002) AND ${isSection ? 'ST_Intersects(w.geom, a.geom)' : 'ST_DWithin(w.geom::geography, a.geom::geography, 150)'}
      ORDER BY "atPoint" DESC, w.acres DESC NULLS LAST, w.id`, argsWithPoint);
  if (parts === null) return rows;
  const left = (part, field) => parts.some((p) => p.part === part && p[field] > 0);
  for (const { here } of rows.filter((w) => w.here)) {
    for (const part of ['free', 'partly']) {
      if (!left(part, 'acres')) here[part] = 0;
      if (!left(part, 'acresNonMetal')) here[part + 'Nm'] = 0;
    }
  }
  return rows;
}

module.exports = { HOLDS, readWasteSetup, readWaste, wasteAt };
