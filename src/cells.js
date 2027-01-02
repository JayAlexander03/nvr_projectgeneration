// The 40-acre cells (quarter-quarter sections) a candidate is outlined on.
//
// BLM's own cells are copied one township at a time, the first time the
// geologist outlines there, and then kept: the one case where the app reads a
// government server while it is being used (owner, 25 December 2026). Where BLM
// has no such cell, the ground is cut into approximate ones.
'use strict';

const { getSetting } = require('./sync/run');
const { shapeFrom } = require('./sync/shape');
const { GRID, LAND_INPUTS, missingInputs } = require('./sync/scores');
const { mappedStates } = require('./sync/cell-minerals');
const { PATENT_STATES } = require('./sync/mineral-estate');
const { isExact, FULL_FROM } = require('./sync/targets');
const { RANK } = require('./ranked');
const { namedInTownship } = require('./named-claims');
const { unmappedOn } = require('./unmapped');
const { townshipName } = require('./tiles');

const refuse = (status, message) => Object.assign(new Error(message), { status });

const ACRE = 4046.8564224; // square metres
const SIDE = 402.336; // metres, a quarter of a mile
// Aliquot parts and lots. Everything else in BLM's layer (mineral surveys, town blocks, tracts,
// whole sections) is not a 40-acre cell: that ground is cut like unsurveyed ground.
const CELL_TYPES = new Set(['A', 'B', 'L', 'O', 'V', 'U']);
const MAX_ACRES = 200; // a "cell" larger than this is a whole tract
const LEAST_ACRES = 0.2; // BLM has slivers under this as cells; a claim over one would pass for a shared boundary
const MAX_PARTS = 30; // cells along one side: a whole unsurveyed township has 24, only offshore blocks have more
const MIN_ACRES = 0.5; // leftovers smaller or narrower than this are only seams between shapes
const MIN_WIDTH = 10; // metres
const QUARTERS = ['NW', 'NE', 'SW', 'SE'];

// ------------------------------------------------------------------- copy

const labelOf = (p) => {
  const text = String(p.SECDIVLAB ?? '').trim();
  const suffix = String(p.SECDIVSUF ?? '').trim();
  const lot = /^L\s*(.+)$/.exec(text);
  const name = lot ? 'Lot ' + lot[1] : text || String(p.SECDIVNO ?? '').trim() || 'Part';
  return name + (suffix ? ' (' + suffix + ')' : '');
};

// Cuts a section into cells of about 40 acres from its four corners. The outer
// cells reach beyond it, so that clipping them to the section leaves no gap.
// None for a shape far larger than a township.
function cutSection(shape) {
  const points = shape.coordinates.flatMap((polygon) => polygon[0]);
  const shrink = Math.cos((points[0][1] * Math.PI) / 180);
  const corner = (sx, sy) => points.reduce((a, b) => (sx * b[0] * shrink + sy * b[1] > sx * a[0] * shrink + sy * a[1] ? b : a));
  const [nw, ne, sw, se] = [corner(-1, 1), corner(1, 1), corner(-1, -1), corner(1, -1)];
  const metres = (a, b) => Math.hypot((a[0] - b[0]) * shrink, a[1] - b[1]) * 111195;
  const parts = (length) => Math.max(1, Math.round(length / SIDE));
  const across = parts((metres(nw, ne) + metres(sw, se)) / 2);
  const down = parts((metres(nw, sw) + metres(ne, se)) / 2);
  if (across > MAX_PARTS || down > MAX_PARTS) return [];
  const at = (u, v) => [0, 1].map((i) => (1 - v) * ((1 - u) * nw[i] + u * ne[i]) + v * ((1 - u) * sw[i] + u * se[i]));
  const edge = (i, n) => (i === 0 ? -0.4 : i === n ? 1.4 : i / n);
  const cells = [];
  for (let r = 0; r < down; r += 1) {
    for (let c = 0; c < across; c += 1) {
      const label = across === 4 && down === 4
        ? QUARTERS[(r % 2) * 2 + (c % 2)] + QUARTERS[(r >> 1) * 2 + (c >> 1)] // the smaller part first, as BLM writes it
        : 'Part ' + (r * across + c + 1);
      const ring = [[c, r], [c, r + 1], [c + 1, r + 1], [c + 1, r], [c, r]].map(([x, y]) => at(edge(x, across), edge(y, down)));
      cells.push({ label, shape: { type: 'Polygon', coordinates: [ring] } });
    }
  }
  return cells;
}

async function readFromBlm(db, arcgis, plss) {
  const { url } = (await db.query("SELECT url FROM meta.source WHERE code = 'blm_plss'")).rows[0];
  const rows = [];
  try {
    const layer = await arcgis.findLayer(url, /^PLSS Intersected$/i);
    const read = await arcgis.readLayer(layer, {
      where: "PLSSID = '" + plss + "'",
      fields: ['FRSTDIVID', 'SECDIVID', 'SECDIVTYP', 'SECDIVNO', 'SECDIVSUF', 'SECDIVLAB'],
      geometryPrecision: 7,
      onPage: async (features) => { rows.push(...features); },
    });
    // Cells BLM listed and then did not send would be cut as if it had none.
    if (read.vanished.length > 0) throw new Error(read.vanished.length + ' records were listed but not sent');
  } catch (err) {
    throw refuse(424, 'The 40-acre cells of this township could not be copied from BLM. Check the internet connection and try again. (' + err.message + ')');
  }
  return rows;
}

// Stores the cells of one township, unless they are stored already.
async function storeTownship(client, plss, features) {
  await client.query("SELECT pg_advisory_xact_lock(hashtext('cells:' || $1))", [plss]);
  if ((await client.query('SELECT 1 FROM land.township_cells WHERE plss_id = $1', [plss])).rowCount > 0) return;
  const pieces = features
    .filter((f) => f.geometry && f.properties.SECDIVID && f.properties.FRSTDIVID && CELL_TYPES.has(f.properties.SECDIVTYP))
    .map((f) => ({ id: f.properties.SECDIVID, section: f.properties.FRSTDIVID, label: labelOf(f.properties), shape: f.geometry }));
  // BLM stores some cells in several pieces under one id.
  await client.query('DROP TABLE IF EXISTS pg_temp.new_cell');
  await client.query(
    `CREATE TEMP TABLE new_cell ON COMMIT DROP AS
     SELECT id, section_id, label, false AS is_approximate, geom, ST_Area(geom::geography) / ${ACRE} AS acres FROM (
       SELECT p.id, min(p.section) AS section_id, min(p.label) AS label,
              ST_Multi(ST_CollectionExtract(CASE WHEN count(*) = 1 THEN (array_agg(p.geom))[1] ELSE ST_Union(p.geom, ${GRID}) END, 3)) AS geom
         FROM (SELECT x.id, x.section, x.label, ${shapeFrom('x.shape')} AS geom
                 FROM jsonb_to_recordset($1::jsonb) AS x (id text, section text, label text, shape jsonb)
                 JOIN land.section s ON s.section_id = x.section AND s.plss_id = $2) AS p
        WHERE p.geom IS NOT NULL GROUP BY p.id) AS merged
      WHERE NOT ST_IsEmpty(geom)`,
    [JSON.stringify(pieces), plss]
  );
  await client.query(`DELETE FROM new_cell WHERE acres > ${MAX_ACRES} OR acres < ${LEAST_ACRES}`);
  // The ground of each section that no cell covers. A township BLM has no sections for is cut as one piece.
  await client.query('DROP TABLE IF EXISTS pg_temp.uncovered');
  await client.query(
    `CREATE TEMP TABLE uncovered ON COMMIT DROP AS
     SELECT s.section_id, s.geom AS section, CASE WHEN c.geom IS NULL THEN s.geom ELSE ST_CollectionExtract(ST_Difference(s.geom, c.geom, ${GRID}), 3) END AS geom
       FROM (SELECT section_id, geom FROM land.section WHERE plss_id = $1
             UNION ALL SELECT plss_id, geom FROM land.township WHERE plss_id = $1 AND NOT EXISTS (SELECT 1 FROM land.section WHERE plss_id = $1)) s
       LEFT JOIN (SELECT section_id, ST_CollectionExtract(ST_Union(geom, ${GRID}), 3) AS geom FROM new_cell GROUP BY section_id) c USING (section_id)`,
    [plss]
  );
  const open = await client.query(
    `SELECT section_id, ST_AsGeoJSON(section, 9)::jsonb AS shape FROM uncovered WHERE ST_Area(geom::geography) >= ${MIN_ACRES * ACRE}`
  );
  const cut = open.rows.flatMap((s) => cutSection(s.shape).map((c) => ({ section: s.section_id, ...c })));
  await client.query(
    `INSERT INTO new_cell
     SELECT section_id || '~' || replace(label, ' ', ''), section_id, label, true, ST_Multi(geom), ST_Area(geom::geography) / ${ACRE}
       FROM (SELECT u.section_id, x.label,
                    ST_CollectionExtract(ST_Intersection(u.geom, ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON(x.shape), 4326)), ${GRID}), 3) AS geom
               FROM jsonb_to_recordset($1::jsonb) AS x (section text, label text, shape jsonb) JOIN uncovered u ON u.section_id = x.section) AS clipped
      WHERE NOT ST_IsEmpty(geom) AND ST_Area(geom::geography) >= ${MIN_ACRES * ACRE}
        AND 2 * ST_Area(geom::geography) / ST_Perimeter(geom::geography) >= ${MIN_WIDTH}`,
    [JSON.stringify(cut)]
  );
  if ((await client.query('SELECT 1 FROM new_cell LIMIT 1')).rowCount === 0) throw refuse(409, 'No 40-acre cells can be drawn here: the ground is on record only as one very large block.');
  await client.query(
    `INSERT INTO land.quarter_quarter (qq_id, plss_id, section_id, label, is_approximate, acres, geom)
     SELECT id, $1, section_id, label, is_approximate, round(acres::numeric, 2), geom FROM new_cell`,
    [plss]
  );
  await client.query(
    'INSERT INTO land.township_cells (plss_id, cells, approximate) SELECT $1, count(*), count(*) FILTER (WHERE is_approximate) FROM new_cell',
    [plss]
  );
}

function createCells(pool, arcgis) {
  const copying = new Map(); // township -> the copy under way, shared by everyone who asks

  // Makes sure the cells of a township are stored. True when they had to be copied.
  async function ensure(plss) {
    if (!/^[A-Z0-9]{5,40}$/.test(plss)) throw refuse(404, 'No township with that number.');
    if ((await pool.query('SELECT 1 FROM land.township_cells WHERE plss_id = $1', [plss])).rowCount > 0) return false;
    if (!copying.has(plss)) {
      copying.set(plss, (async () => {
        const features = await readFromBlm(pool, arcgis, plss);
        const client = await pool.connect();
        try {
          await client.query('BEGIN');
          await storeTownship(client, plss, features);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => {});
          throw err;
        } finally {
          client.release();
        }
      })().finally(() => copying.delete(plss)));
    }
    await copying.get(plss);
    return true;
  }

  // The cells of the townships asked for, each judged, for the outline mode of the Explorer.
  // `ask` is one of { lon, lat }, { section: id }, { closed: serial number } or { candidate: id }.
  async function open(ask) {
    await requireLand(pool);
    const { townships, picked, name, footprint } = await whichTownships(pool, ask ?? {});
    const answer = [];
    for (const t of townships) {
      const copied = await ensure(t.plss);
      answer.push({ ...t, copied, ...(await readTownshipCells(pool, t.plss)) });
    }
    // Of a closed claim: the cells that lie mostly inside its footprint. One smaller than half a cell: the cell most of it is in.
    const under = !footprint ? [] : (
      await pool.query(
        `SELECT q.qq_id AS id, ST_Area(ST_Intersection(q.geom, k.geom, ${GRID})) / ST_Area(q.geom) AS share
           FROM land.quarter_quarter q JOIN claims.closed_claim k ON k.serial_number = $1
          WHERE q.plss_id = ANY ($2) AND ST_Intersects(q.geom, k.geom) ORDER BY share DESC, q.qq_id`,
        [footprint, townships.map((t) => t.plss)]
      )
    ).rows;
    const most = under.filter((c) => c.share >= 0.5);
    const suggested = most.length > 0 ? most : under.filter((c) => c.share > 0).slice(0, 1);
    return { townships: answer, picked: footprint ? suggested.map((c) => c.id) : picked, small: Boolean(footprint) && most.length === 0, name: name ?? null };
  }

  return { ensure, open };
}

const TOWNSHIP = `t.plss_id AS plss, ${townshipName('t.label')} AS label, t.state,
  ST_XMin(t.geom) AS west, ST_YMin(t.geom) AS south, ST_XMax(t.geom) AS east, ST_YMax(t.geom) AS north`;

async function whichTownships(db, { lon, lat, section, closed, candidate }) {
  if (typeof closed === 'string') {
    const k = (await db.query('SELECT claim_name, geom IS NOT NULL AS has_shape FROM claims.closed_claim WHERE serial_number = $1', [closed])).rows[0];
    if (!k) throw refuse(404, 'No closed claim with that serial number is stored.');
    if (!k.has_shape) throw refuse(400, 'BLM gave this claim no shape, so its ground is not known.');
    const { rows } = await db.query(
      `SELECT ${TOWNSHIP} FROM land.township t JOIN claims.closed_claim k ON k.serial_number = $1 AND ST_Intersects(t.geom, k.geom)
        WHERE ST_Area(ST_Intersection(t.geom, k.geom, ${GRID})) > 0.01 * ST_Area(k.geom)
        ORDER BY ST_Area(ST_Intersection(t.geom, k.geom, ${GRID})) DESC LIMIT 4`,
      [closed]
    );
    if (rows.length === 0) throw refuse(404, 'The ground of this claim lies outside the townships the app has.');
    return { townships: rows, footprint: closed, name: k.claim_name };
  }
  if (typeof section === 'string') {
    const { rows } = await db.query(`SELECT ${TOWNSHIP} FROM land.township t JOIN app.ranked_section s USING (plss_id) WHERE s.section_id = $1`, [section]);
    if (rows.length === 0) throw refuse(404, 'That section is not on record any more. Click it on the map again.');
    return { townships: rows, picked: [] };
  }
  if (candidate !== undefined) {
    const { rows } = await db.query(
      `SELECT ${TOWNSHIP} FROM land.township t WHERE t.plss_id IN (
         SELECT q.plss_id FROM app.candidate_cell c JOIN land.quarter_quarter q USING (qq_id) WHERE c.candidate_id = $1) ORDER BY t.plss_id`,
      [Number.isInteger(candidate) ? candidate : -1]
    );
    if (rows.length === 0) throw refuse(404, 'There is no such candidate. It may have been deleted.');
    const cells = await db.query('SELECT qq_id FROM app.candidate_cell WHERE candidate_id = $1 ORDER BY qq_id', [candidate]);
    return { townships: rows, picked: cells.rows.map((r) => r.qq_id) };
  }
  if (typeof lon !== 'number' || typeof lat !== 'number' || !(Math.abs(lon) <= 180) || !(Math.abs(lat) <= 90)) throw refuse(400, 'The place could not be read.');
  // Townships can overlap by a hair, or hold another part of the ground: the one with a section here comes first.
  const { rows } = await db.query(
    `SELECT ${TOWNSHIP} FROM land.township t, (SELECT ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326) AS p) x
      WHERE ST_Intersects(t.geom, x.p)
      ORDER BY EXISTS (SELECT 1 FROM land.section s WHERE s.plss_id = t.plss_id AND ST_Intersects(s.geom, x.p)) DESC, ST_Area(t.geom) LIMIT 1`,
    [lon, lat]
  );
  if (rows.length === 0) throw refuse(404, 'No township is on record here, so there are no 40-acre cells to pick.');
  return { townships: rows, picked: [] };
}

// ------------------------------------------------------------------ judge

// What lies on each of the given cells ($1: cell ids; $2: the least overlap, in acres, that counts as a claim).
// Shares are of the cell, 0 to 1. `usable` is open or private land under no closure; `avail` leaves out
// private land and whatever a claim covers. `split` is private land over federal minerals that include
// hardrock, `metals_only` usable ground that is closed except to metals, `unshown` open land where no such minerals are mapped; null where they are not mapped ($3: states that are).
// In the states of $4 only patents say who owns the minerals: `split` is null where none does, and `unshown` always. `unknown` is the share
// nothing speaks for, `unclear` the share of patents that kept the minerals but may have lost them since or are only roughly placed. California's private
// land is on no surface map, so there the ground of such a patent counts as private where no public land layer names it.
// `exact` counts the claims whose true outline is known. Of the others BLM only names the quarter section: `used` is the share of the
// cell they take up if spread evenly over it, and "avail" leaves that out.
// `plat` is ground nothing closes that may not be open to claims all the same, `plat_nonmetal` the same except to metals.
// What is left of shape `a` without shape `b`, either missing; and the share of the cell a shape covers.
const left = (a, b) => `CASE WHEN ${b} IS NULL THEN ${a} ELSE ST_CollectionExtract(ST_Difference(${a}, ${b}, ${GRID}), 3) END`;
const part = (g) => `least(1, coalesce(ST_Area(${g}) / area, 0))::float8`;
const FACTS = `
  WITH cell AS MATERIALIZED (
    SELECT q.qq_id, q.section_id, q.acres::float8 AS acres, q.geom, nullif(ST_Area(q.geom), 0) AS area, coalesce(t.state, left(q.plss_id, 2)) = ANY ($3) AS mapped, coalesce(t.state, left(q.plss_id, 2)) AS state, coalesce(t.state, left(q.plss_id, 2)) = ANY ($4) AS by_patents
      FROM land.quarter_quarter q LEFT JOIN land.township t USING (plss_id) WHERE q.qq_id = ANY ($1)
  ), pieces AS (
    SELECT c.qq_id, f.land_class::text AS kind, f.geom, NULL::text AS serial, false AS exact, NULL::float8 AS takes FROM cell c JOIN land.surface f ON f.land_class IN ('open', 'private') AND ST_Intersects(f.geom, c.geom)
    UNION ALL SELECT c.qq_id, CASE WHEN d.closes_land THEN 'designation' WHEN d.plat_note IS NOT NULL THEN 'plat' ELSE 'study' END, d.geom, NULL, false, NULL FROM cell c JOIN land.designation d ON (d.closes_land OR d.plat_note IS NOT NULL OR d.kind = 'wilderness_study_area') AND ST_Intersects(d.geom, c.geom)
    UNION ALL SELECT c.qq_id, CASE WHEN w.effect = 'closes_nonmetallic' THEN 'nonmetal' ELSE 'withdrawn' END, w.geom, NULL, false, NULL
                FROM cell c JOIN land.withdrawal w ON w.is_current AND w.effect IS DISTINCT FROM 'open' AND ST_Intersects(w.geom, c.geom)
    UNION ALL SELECT c.qq_id, CASE WHEN w.plat_effect = 'closes' THEN 'plat' ELSE 'plat_nonmetal' END, w.geom, NULL, false, NULL
                FROM cell c JOIN land.withdrawal w ON w.is_current AND w.plat_effect IS NOT NULL AND ST_Intersects(w.geom, c.geom)
    UNION ALL SELECT c.qq_id, 'private', ST_CollectionExtract(ST_Intersection(f.geom, e.geom, ${GRID}), 3), NULL, false, NULL
                FROM cell c JOIN land.surface f ON c.mapped AND c.by_patents AND c.state = 'CA' AND f.agency_code = 'UND' AND f.land_class = 'excluded' AND ST_Intersects(f.geom, c.geom)
                JOIN land.mineral_estate e ON e.class = 'hardrock' AND ST_Intersects(e.geom, c.geom) AND ST_Intersects(e.geom, f.geom)
    UNION ALL SELECT c.qq_id, 'hardrock', e.geom, NULL, false, NULL FROM cell c JOIN land.mineral_estate e ON c.mapped AND e.class = 'hardrock' AND ST_Intersects(e.geom, c.geom)
    UNION ALL SELECT c.qq_id, 'unclear', e.geom, NULL, false, NULL FROM cell c JOIN land.mineral_estate e ON c.mapped AND c.by_patents AND e.class = 'undetermined' AND ST_Intersects(e.geom, c.geom)
    UNION ALL SELECT c.qq_id, 'claim', k.geom, k.serial_number, ${isExact('k')}, claims.acres_taken(k.claim_type, k.acres) / nullif(ST_Area(k.geom), 0) FROM cell c JOIN claims.claim k ON k.is_open AND ST_Intersects(k.geom, c.geom)
    -- A claim without a shape can lie anywhere in the sections named for it.
    UNION ALL SELECT c.qq_id, 'claim', c.geom, p.serial_number, false, claims.acres_taken(k.claim_type, k.acres) / nullif(ST_Area(s.geom), 0)
                     / (SELECT count(*) FROM claims.claim_placement o WHERE o.serial_number = p.serial_number)
                FROM cell c JOIN land.section s USING (section_id) JOIN claims.claim_placement p USING (section_id) JOIN claims.claim k ON k.serial_number = p.serial_number AND k.is_open AND k.geom IS NULL
  ), cut AS MATERIALIZED (
    SELECT p.qq_id, p.kind, p.serial, p.exact, p.takes, c.acres,
           CASE WHEN ST_Covers(p.geom, c.geom) THEN c.geom ELSE ST_CollectionExtract(ST_Intersection(p.geom, c.geom, ${GRID}), 3) END AS g
      FROM pieces p JOIN cell c USING (qq_id)
  ), kinds AS (
    SELECT qq_id, ${['open', 'private', 'designation', 'withdrawn', 'nonmetal', 'study', 'hardrock', 'unclear', 'plat', 'plat_nonmetal']
    .map((kind) => `ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE kind = '${kind}'), 3) AS ${kind}_g`).join(', ')},
           ST_CollectionExtract(ST_Union(g, ${GRID}) FILTER (WHERE exact), 3) AS claim_g,
           count(DISTINCT serial) FILTER (WHERE kind = 'claim' AND ST_Area(g::geography) >= $2::float8 * ${ACRE})::int AS claims,
           count(DISTINCT serial) FILTER (WHERE exact AND ST_Area(g::geography) >= $2::float8 * ${ACRE})::int AS exact,
           least(1, coalesce(sum(takes * ST_Area(g)) FILTER (WHERE kind = 'claim' AND NOT exact) / nullif(max(acres), 0), 0)) AS used
      FROM cut WHERE NOT ST_IsEmpty(g) GROUP BY qq_id
  ), shut AS (
    SELECT c.qq_id AS id, c.area, c.mapped, c.by_patents, k.*,
           ST_CollectionExtract((SELECT ST_Union(x, ${GRID}) FROM unnest(ARRAY[designation_g, withdrawn_g]) AS x), 3) AS shut_metal,
           ST_CollectionExtract((SELECT ST_Union(x, ${GRID}) FROM unnest(ARRAY[designation_g, withdrawn_g, nonmetal_g]) AS x), 3) AS shut_nonmetal
      FROM cell c LEFT JOIN kinds k ON k.qq_id = c.qq_id
  ), freed AS MATERIALIZED (
    SELECT s.*, ${left('open_g', 'shut_metal')} AS open_metal, ${left('private_g', 'shut_metal')} AS private_metal,
           ${left('open_g', 'shut_nonmetal')} AS open_nonmetal, ${left('private_g', 'shut_nonmetal')} AS private_nonmetal
      FROM shut s
  )
  SELECT id, coalesce(claims, 0) AS claims, coalesce(exact, 0) AS exact, coalesce(used, 0)::float8 AS used,
         CASE WHEN mapped AND (NOT by_patents OR ${part('hardrock_g')} >= 0.01) THEN greatest(0, ${part('private_g')} - ${part(left('private_g', 'hardrock_g'))}) END AS split,
         CASE WHEN mapped AND NOT by_patents THEN ${part(left('open_g', 'hardrock_g'))} END AS unshown,
         CASE WHEN NOT mapped THEN 1 WHEN by_patents THEN greatest(0, 1 - ${part('hardrock_g')} - ${part(left('unclear_g', 'hardrock_g'))}) ELSE 0 END::float8 AS unknown,
         ${part(left('unclear_g', 'hardrock_g'))} AS unclear, mapped AND by_patents AS by_patents,
         ${['open', 'private', 'designation', 'withdrawn', 'nonmetal', 'study'].map((kind) => part(kind + '_g') + ' AS ' + kind).join(', ')},
         ${part(left('plat_g', 'shut_metal'))} AS plat, ${part(left('plat_nonmetal_g', 'shut_metal'))} AS plat_nonmetal,
         greatest(0, ${part('open_metal')} + ${part('private_metal')} - ${part('open_nonmetal')} - ${part('private_nonmetal')}) AS metals_only,
         ${['metal', 'nonmetal'].map((kind) => `least(1, ${part('open_' + kind)} + ${part('private_' + kind)}) AS usable_${kind},
         ${part(left('open_' + kind, 'claim_g'))} * CASE WHEN claims > 0 THEN 1 - used ELSE 1 END AS avail_${kind}`).join(',\n         ')}
    FROM freed`;

// A cell looks free while the claims or closures that say otherwise were never loaded.
async function requireLand(db) {
  const missing = await missingInputs(db, LAND_INPUTS);
  if (missing.length > 0) throw refuse(409, 'Nothing can be outlined yet: claims and closures are not all loaded. Run a sync from Data health first. Still to load: ' + missing.join(', ') + '.');
}

async function readFacts(db, ids) {
  const min = Number(await getSetting(db, 'cell_min_overlap_acres'));
  const closedFrom = Number(await getSetting(db, 'cell_closed_percent')) / 100;
  const { rows } = await db.query(FACTS, [ids, min, await mappedStates(db), PATENT_STATES]);
  return new Map(rows.map((r) => [r.id, { ...r, metal: judge(r, 'metal', closedFrom), nonMetal: judge(r, 'nonmetal', closedFrom) }]));
}

// free, partly (a part is closed), split (private land, mostly over federal minerals), private, part_claimed (claims lie somewhere in its
// quarter section and leave room), closed or claimed. The last two cannot be picked.
function judge(f, kind, closedFrom) {
  const closed = 1 - f['usable_' + kind];
  if (f.exact > 0 || (f.claims > 0 && 1 - f.used < FULL_FROM)) return 'claimed';
  if (closed >= closedFrom) return 'closed';
  if (f.claims > 0) return 'part_claimed';
  if (f.private >= 0.5) return f.split >= f.private / 2 ? 'split' : 'private';
  return closed >= 0.01 ? 'partly' : 'free';
}
const PICKABLE = new Set(['free', 'partly', 'split', 'private', 'part_claimed']);

async function readTownshipCells(db, plss) {
  const cells = (
    await db.query(
      `SELECT q.qq_id, q.section_id, app.ranked_id(q.section_id, q.geom) AS ranked, q.label, q.is_approximate, q.acres::float8 AS acres, ST_AsGeoJSON(q.geom, 6)::jsonb AS shape
         FROM land.quarter_quarter q WHERE q.plss_id = $1 ORDER BY q.qq_id`,
      [plss]
    )
  ).rows;
  const facts = await readFacts(db, cells.map((c) => c.qq_id));
  const [unmapped, named] = [await unmappedOn(db, [...new Set(cells.map((c) => c.section_id))]), await namedInTownship(db, plss)];
  const sections = (
    await db.query(
      `SELECT s.section_id AS id, s.label, (SELECT jsonb_object_agg(e.commodity_code, ${RANK('e.facts')}) FROM app.section_evidence e WHERE e.section_id = s.section_id) AS evidence
         FROM app.ranked_section s WHERE s.plss_id = $1 AND s.section_id NOT IN (SELECT cut_from FROM app.section_square) ORDER BY s.label, s.section_id`,
      [plss]
    )
  ).rows;
  return {
    sections,
    approximate: cells.filter((c) => c.is_approximate).length,
    cells: cells.map((c) => {
      const f = facts.get(c.qq_id);
      return {
        id: c.qq_id, section: c.ranked, label: c.label, acres: c.acres, approximate: c.is_approximate, shape: c.shape,
        metal: f.metal, nonMetal: f.nonMetal, availMetal: f.avail_metal, availNonMetal: f.avail_nonmetal,
        claims: f.claims, used: f.used, private: f.private, split: f.split, unshown: f.unshown, study: f.study, designation: f.designation, withdrawn: f.withdrawn, nonmetal: f.nonmetal, metalsOnly: f.metals_only, open: f.open, plat: f.plat, platNonMetal: f.plat_nonmetal,
        unmapped: unmapped.filter((w) => w.places.includes(c.section_id)).map((w) => ({ name: w.case_name || w.case_number, effect: w.effect, plat_effect: w.plat_effect })),
        // Active claims whose text names its section and whose shape does not reach that section, and those of the township's that are drawn on this cell.
        named: named.names.get(c.section_id) ?? [], namedDrawn: named.drawn.get(c.qq_id) ?? [],
      };
    }),
  };
}

// From this share of a cell on, federal land without mapped federal minerals is worth a warning: less is only two maps that do not line up.
const UNSHOWN_FROM = 0.1;

module.exports = { createCells, readFacts, requireLand, PICKABLE, UNSHOWN_FROM, cutSection, refuse, ACRE };
