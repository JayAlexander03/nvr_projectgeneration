// Closed claims by company for the Explorer: the largest holders in view, and who held a section.
'use strict';

const { getSetting } = require('./sync/run');
const { isBuilt, YEARS } = require('./sync/past-claims');

const refuse = (status, message) => Object.assign(new Error(message), { status });
const BUSIEST = 8;
const DRAWN = 40; // outlines of one holder: its largest
const LISTED = 12;
const day = (column) => `to_char(${column}, 'YYYY-MM-DD')`;
// The company of a name, as the Companies page has it now.
const COMPANY = `LEFT JOIN LATERAL (SELECT min(a.company_id) AS company_id, count(*) > 0 AS known FROM claims.claimant a WHERE a.name_norm = p.name_norm AND NOT a.is_masked) l ON true LEFT JOIN claims.company co ON co.id = l.company_id`;

async function readPastSetup(db) {
  const built = await isBuilt(db);
  const at = built ? (await db.query(`SELECT ${day('as_of')} AS day, to_char(gap_from, 'FMMonth YYYY') || ' to ' || to_char(gap_to, 'FMMonth YYYY') AS gap FROM app.past_state`)).rows[0] : null;
  // `gap`: when a claim closed that is only known to have closed between the two sources.
  return { built, asOf: at?.day ?? null, gap: at?.gap ?? null, years: YEARS };
}

async function readLargest(db, query) {
  const years = Number(query.years);
  const box = String(query.box ?? '').split(',').map(Number);
  if (query.years === undefined || !YEARS.includes(years)) throw refuse(400, 'That is not a period the map offers.');
  if (box.length !== 4 || box.some((n) => !Number.isFinite(n)) || box[0] >= box[2] || box[1] >= box[3]) throw refuse(400, 'That is not a part of the map.');
  // Finer than a pixel of a map 1,500 wide.
  const finest = (box[2] - box[0]) / 3000;
  const { rows } = await db.query(
    `WITH seen AS MATERIALIZED (SELECT id, party_id, claims, closed FROM app.past_group WHERE years = $1 AND geom && ST_MakeEnvelope($2, $3, $4, $5, 4326)
                 AND (geom @ ST_MakeEnvelope($2, $3, $4, $5, 4326) OR ST_Intersects(geom, ST_MakeEnvelope($2, $3, $4, $5, 4326)))),
     parties AS (SELECT p.id, p.name, p.name_norm, l.company_id, l.known, co.name AS company, co.website FROM (SELECT DISTINCT party_id FROM seen) s JOIN claims.past_party p ON p.id = s.party_id ${COMPANY}),
     owned AS (SELECT s.*, coalesce('c' || p.company_id, 'p' || p.id) AS owner, p.* FROM seen s JOIN parties p ON p.id = s.party_id),
     largest AS (SELECT owner, min(company_id) AS company_id, coalesce(min(company), min(name)) AS name, sum(claims)::int AS claims, max(closed) AS closed, count(*) OVER ()::int AS total FROM (SELECT party_id, claims, closed, owner, company_id, company, name FROM owned) o
                  GROUP BY owner ORDER BY claims DESC, owner LIMIT ${BUSIEST})
     SELECT b.name, b.company_id AS "companyId", b.claims, ${day('b.closed')} AS closed, b.total, x.groups
       FROM largest b CROSS JOIN LATERAL (
         SELECT jsonb_agg(jsonb_build_object('id', g.id, 'claims', g.claims, 'at', jsonb_build_array(round(ST_X(g.middle)::numeric, 5), round(ST_Y(g.middle)::numeric, 5)),
                  'box', jsonb_build_array(round(ST_XMin(g.geom)::numeric, 5), round(ST_YMin(g.geom)::numeric, 5), round(ST_XMax(g.geom)::numeric, 5), round(ST_YMax(g.geom)::numeric, 5)),
                  'label', CASE WHEN g.rank <= 3 THEN ST_AsGeoJSON(CASE WHEN g.middle && g.view THEN g.middle ELSE ST_PointOnSurface(ST_Intersection(g.geom, g.view)) END, 5)::jsonb -> 'coordinates' END,
                  'geometry', ST_AsGeoJSON(ST_SimplifyPreserveTopology(g.geom, $6), 5)::jsonb) ORDER BY g.claims DESC, g.id) AS groups
           FROM (SELECT g.*, ST_MakeEnvelope($2, $3, $4, $5, 4326) AS view, row_number() OVER (ORDER BY g.claims DESC, g.id) AS rank FROM app.past_group g WHERE g.id IN (SELECT o.gid FROM (SELECT s.id AS gid, coalesce('c' || p.company_id, 'p' || p.id) AS owner FROM seen s JOIN parties p ON p.id = s.party_id) o WHERE o.owner = b.owner)
                  ORDER BY g.claims DESC, g.id LIMIT ${DRAWN}) g) x
      ORDER BY b.claims DESC, b.name`,
    [years, ...box, finest]
  );
  return { years, total: rows[0]?.total ?? 0, parties: rows.map(({ total, ...r }) => r) };
}

// Who held claims on a section that have closed, the latest first and those without a day last. Names BLM hides or lacks are one line.
async function pastOf(db, sectionId) {
  const { rows } = await db.query(
    `WITH here AS (
       SELECT h.*, coalesce('c' || l.company_id, 'p' || h.party_id, '') AS owner, p.name, p.name_norm, l.known, co.id AS company_id, co.name AS company, co.website
         FROM app.past_holding h LEFT JOIN claims.past_party p ON p.id = h.party_id ${COMPANY} WHERE h.section_id = $1)
     SELECT *, count(*) OVER ()::int AS total FROM (
       SELECT coalesce(min(company), min(name)) AS name, min(company_id) AS "companyId", min(website) AS website, coalesce(bool_or(known), false) AS known, min(name_norm) AS norm,
              sum(claims)::int AS claims, ${day('min(located)')} AS located, ${day('max(closed)')} AS closed, (array_agg(is_loose ORDER BY closed DESC NULLS LAST))[1] AS "isLoose",
              ARRAY(SELECT stem FROM here x, unnest(x.stems) WITH ORDINALITY AS u (stem, n) WHERE x.owner = h.owner GROUP BY stem ORDER BY min(n), max(x.claims) DESC, stem LIMIT 3) AS stems,
              array_agg(DISTINCT name) FILTER (WHERE company IS NOT NULL AND name <> company) AS spelled
         FROM here h GROUP BY owner) x
      ORDER BY closed DESC NULLS LAST, claims DESC, name LIMIT ${LISTED}`, [sectionId]);
  return { total: rows[0]?.total ?? 0, masked: await getSetting(db, 'masked_claimant_label'), holders: rows.map(({ total, ...r }) => r) };
}

module.exports = { readPastSetup, readLargest, pastOf };
