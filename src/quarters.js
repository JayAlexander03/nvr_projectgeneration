// The quarters of a section (160 acres), for the report on the ground clicked.
'use strict';

const { isExact } = require('./sync/targets');

const QUARTERS = ['NE', 'NW', 'SW', 'SE'];
// A section is a mile square. One with lots, a sliver along a grant or a state line has no such quarters.
const SIDE = [1400, 1850]; // metres
const LEAST_FILL = 0.97; // of the four corners joined by straight lines

const METRES = 111195; // of a degree of latitude

// The quarters of the outline (GeoJSON) of a section, cut as BLM draws them: from the middle of each side to the middle of the side
// opposite. Against 26,884 quarter sections of BLM's claim shapes, half differ by less than 0.01% of the quarter and 97% by less than 5%.
// Null where the section is not close to a square. Each reaches past the outline, to be cut to the section itself.
function quartersOf(outline) {
  if (outline.coordinates.length !== 1 || outline.coordinates[0].length !== 1) return null;
  const ring = outline.coordinates[0][0];
  const [lon0, lat0] = ring[0];
  const scale = Math.cos((lat0 * Math.PI) / 180);
  const at = ring.map(([lon, lat]) => [(lon - lon0) * scale * METRES, (lat - lat0) * METRES]);
  const furthest = (east, north) => at.reduce((best, p) => (p[0] * east + p[1] * north > best[0] * east + best[1] * north ? p : best));
  const corner = { NE: furthest(1, 1), NW: furthest(-1, 1), SW: furthest(-1, -1), SE: furthest(1, -1) };
  const sides = QUARTERS.map((q, i) => [corner[q], corner[QUARTERS[(i + 1) % 4]]]);
  if (sides.some(([a, b]) => { const m = Math.hypot(a[0] - b[0], a[1] - b[1]); return m < SIDE[0] || m > SIDE[1]; })) return null;
  const areaOf = (points) => Math.abs(points.reduce((sum, p, i) => { const n = points[(i + 1) % points.length]; return sum + p[0] * n[1] - n[0] * p[1]; }, 0)) / 2;
  const [whole, square] = [areaOf(at), areaOf(QUARTERS.map((q) => corner[q]))];
  if (Math.min(whole, square) / Math.max(whole, square) < LEAST_FILL) return null;
  const [north, west, south, east] = sides.map(([a, b]) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
  // Where the two lines cross.
  const [d, e] = [[south[0] - north[0], south[1] - north[1]], [east[0] - west[0], east[1] - west[1]]];
  const t = ((west[0] - north[0]) * e[1] - (west[1] - north[1]) * e[0]) / (d[0] * e[1] - d[1] * e[0]);
  const middle = [north[0] + t * d[0], north[1] + t * d[1]];
  const past = (p) => [middle[0] + 1.2 * (p[0] - middle[0]), middle[1] + 1.2 * (p[1] - middle[1])];
  const back = ([x, y]) => [lon0 + x / (scale * METRES), lat0 + y / METRES];
  const of = (q, a, b) => { const points = [middle, past(a), past(corner[q]), past(b), middle].map(back); return { type: 'Polygon', coordinates: [points] }; };
  return { NE: of('NE', north, east), NW: of('NW', north, west), SW: of('SW', south, west), SE: of('SE', south, east) };
}

// Whether a point lies in a ring of points.
function isIn([x, y], ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i, i += 1) {
    const [[ax, ay], [bx, by]] = [ring[i], ring[j]];
    if ((ay > y) !== (by > y) && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) inside = !inside;
  }
  return inside;
}

// What lies on the neighbouring quarter reaches a few metres over a line that is only close to the surveyed one. So a shape counts on a
// quarter from this share of the quarter, or of its own ground in the section where that is less: a spring still counts where it lies. It
// counts from any size where it is wider than the doubt about the line, or lies under the point clicked: a strip of wilderness is no sliver.
const COUNTS_FROM = 0.05;
const area = (g) => `ST_Area((${g})::geography)`;
const on = (geom, ground) => area(`ST_Intersection(${geom}, ${ground})`);
const DOUBT = 40; // metres
const isWide = (g) => `NOT ST_IsEmpty(ST_Buffer(ST_Transform(${g}, 5070), -${DOUBT / 2}))`;
const polygons = (g) => `ST_CollectionExtract(${g}, 3)`;
// SQL: does a shape count on the quarter `a.geom` of the section `a.sec`, clicked at `a.at`? `sum`: of shapes taken together, in a query with GROUP BY.
const countsOn = (geom, together = false) => {
  const all = (x) => (together ? `sum(${x})` : x);
  const quarter = together ? `max(${area('a.geom')})` : area('a.geom');
  const any = (x) => (together ? `bool_or(${x})` : x);
  return `(${all(on(geom, 'a.geom'))} > 0 AND (${all(on(geom, 'a.geom'))} >= ${COUNTS_FROM} * least(${quarter}, ${all(on(geom, 'a.sec'))})
    OR ${any(`ST_Intersects(${geom}, a.at)`)} OR ${any(isWide(polygons(`ST_Intersection(${geom}, a.geom)`)))}))`;
};

// The quarter of `section` that holds the point: its name, acres, outline, and `geom` to put into a query. Null where the section has none.
async function quarterAt(db, section, lon, lat) {
  const cut = quartersOf(section.outline);
  const name = cut && QUARTERS.find((q) => isIn([lon, lat], cut[q].coordinates[0]));
  if (!name) return null;
  const { rows: [found] } = await db.query(
    `SELECT encode(ST_AsEWKB(g), 'hex') AS geom, ${area('g')} / 4046.8564224 AS acres, ST_AsGeoJSON(g, 6)::jsonb AS outline
       FROM (SELECT ST_Multi(ST_CollectionExtract(ST_Intersection(s.geom, ST_SetSRID(ST_GeomFromGeoJSON($2), 4326)), 3)) AS g FROM app.ranked_section s WHERE s.section_id = $1) x`,
    [section.section_id, JSON.stringify(cut[name])]
  );
  return { name, ...found };
}

// The open ground of the section (app.section_open) that lies on its quarter. Of ground partly claimed, what the claims of this quarter leave,
// reckoned as src/sync/targets.js does. A narrower strip than the doubt about the line is not ground.
async function openOn(db, sectionId, geom) {
  const wide = (g) => `(SELECT coalesce(sum(${area('d.geom')}), 0) FROM ST_Dump(${polygons(`ST_Intersection(${g}, a.geom)`)}) d WHERE ${isWide('d.geom')})`;
  const { rows } = await db.query(
    `WITH a AS MATERIALIZED (SELECT '${geom}'::geometry AS geom, s.geom AS sec, coalesce(s.cut_from, s.section_id) AS named, s.share FROM app.ranked_section s WHERE s.section_id = $1),
     claim AS MATERIALIZED (
       SELECT ST_CollectionExtract(ST_Intersection(c.geom, a.geom), 3) AS g, ${isExact('c')} AS exact, claims.acres_taken(c.claim_type, c.acres) * ${on('c.geom', 'a.geom')} / nullif(${area('c.geom')}, 0) AS takes
         FROM a JOIN claims.claim c ON c.is_open AND ST_Intersects(c.geom, a.geom)
       UNION ALL
       SELECT a.geom, false, claims.acres_taken(c.claim_type, c.acres) / (SELECT count(*) FROM claims.claim_placement o WHERE o.serial_number = p.serial_number) * a.share * ${area('a.geom')} / ${area('a.sec')}
         FROM a JOIN claims.claim_placement p ON p.section_id = a.named JOIN claims.claim c ON c.serial_number = p.serial_number AND c.is_open AND c.geom IS NULL),
     used AS (
       SELECT sum(takes) FILTER (WHERE NOT exact) AS takes, ST_Union(g) FILTER (WHERE NOT exact) AS named, ST_Union(g) FILTER (WHERE exact) AS exact FROM claim WHERE NOT ST_IsEmpty(g)),
     spare AS (SELECT greatest(0, 1 - takes / nullif(${area('CASE WHEN exact IS NULL THEN named ELSE ST_Difference(named, exact) END')} / 4046.8564224, 0)) AS share FROM used)
     SELECT o.part, (m * k / 4046.8564224)::float8 AS acres, (n * k / 4046.8564224)::float8 AS "acresNonMetal" FROM (
       SELECT o.part, ${wide('o.geom')} AS m, ${wide('CASE WHEN o.geom_nm IS NULL AND o.acres_nm > 0 THEN o.geom ELSE o.geom_nm END')} AS n, CASE WHEN o.part = 'partly' THEN coalesce((SELECT share FROM spare), 0) ELSE 1 END AS k
         FROM app.section_open o, a WHERE o.section_id = $1) o WHERE m * k > 0 ORDER BY o.part`,
    [sectionId]
  );
  return rows;
}

// Percent of the quarter that is federal land open by its manager where no claimable federal minerals are mapped, as src/sync/cell-minerals.js has it for the section.
async function unshownOn(db, geom) {
  return (await db.query(
    `WITH a AS (SELECT '${geom}'::geometry AS geom),
     open AS (SELECT ST_Union(${polygons('ST_Intersection(f.geom, a.geom)')}) AS g FROM land.surface f, a WHERE f.land_class = 'open' AND ST_Intersects(f.geom, a.geom)),
     hard AS (SELECT ST_Union(${polygons('ST_Intersection(e.geom, a.geom)')}) AS g FROM land.mineral_estate e, a WHERE e.class = 'hardrock' AND ST_Intersects(e.geom, a.geom))
     SELECT coalesce(100 * ${area('CASE WHEN hard.g IS NULL THEN open.g ELSE ST_Difference(open.g, hard.g) END')} / ${area('a.geom')}, 0)::float8 AS unshown FROM a, open, hard`
  )).rows[0].unshown;
}

module.exports = { unshownOn, quartersOf, quarterAt, countsOn, openOn };
