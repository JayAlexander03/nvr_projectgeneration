// Places active claims that have no shape on the section their description
// names, counts active claims per township for the zoomed-out map, and finds
// the claims whose text names a section their shape does not reach.
//
// A claim's sections come from one source only, the first of these that finds
// a section:
//   1  BLM's land description, read as written
//   2  the claim listing, read as written
//   3  BLM's land description, read as plain numbers
//   4  the claim listing, read as plain numbers
//   5  either of them, with a half written as a decimal
//   6  the section under the claim listing's point
//
// "As written" is the grid's own form: three digits and a fraction digit
// ('0140W' is range 14 West, '0472E' range 47 1/2 East). Some texts give a
// plain number instead ('0101W' is range 101 West, '0034N' township 34
// North). The township is decided before the section: a plain reading is
// tried only when the township as written does not exist in the claim's
// state, and only when exactly one plain reading does.
//
// A half is '2' in the grid ('0372E' is range 37 1/2 East), but some texts write
// '0375E'. No township of the grid ends in 5, so this reading never replaces
// one as written. Of 23 texts of claims with a shape (28 December 2026) 21 touch
// it, and the other two lie on its edge: BLM drew only the part outside the half range.
//
// The order and the limits were measured on 25 December 2026 against the
// 590,000 active claims that have a shape, by asking whether the section found
// touches the shape:
//   - sections only the description names touch it for 1,994 of 2,103,
//     sections only the listing names for 603 of 988;
//   - a plain reading taken because the township as written exists but lacks
//     that section number was right for 3 of 4,945 listing rows;
//   - where the text finds nothing, the section under the listing's point
//     touches the shape for 7,733 of 9,348 rows (Montana 570 of 1,032, Idaho
//     747 of 1,202), and all but 16 of the misses lie within 5 km. So the
//     point comes last, places a claim only when nothing else does, and is
//     shown as approximate. It cannot check a reading: for ranges of 100 and
//     over the points lie in Nebraska, 840 km from their Wyoming claims.
//
// It reads nothing from outside the database, so it runs after the claims,
// the listings and the grid.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { coveredStates } = require('./stage');
const { quartersOf, quarterQuartersOf } = require('./claimants');

const SOURCE = 'claims_on_grid';

// 'WY 06 0290N 0101W 032 A NE' -> state, 'meridian township range section', the rest.
const DESCRIBED = /^([A-Z]{2}) (\d\d \d{4}[NS] \d{4}[EW] \d{3})(?:\s+(.*))?$/;

// The sections one land description names: 'NV 21 0010N 0382E 028 SE | NV 21 ...'.
function sectionsDescribed(landDescription) {
  const found = [];
  for (const part of String(landDescription ?? '').split('|')) {
    const m = DESCRIBED.exec(part.trim());
    if (m) found.push({ text: m[2], quarters: quartersOf(m[3] ?? ''), pieces: quarterQuartersOf(m[3] ?? '') });
  }
  return found;
}

const count = (n) => Number(n).toLocaleString('en-US');

async function stageParts(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.place_grid, pg_temp.place_township, pg_temp.place_claim, pg_temp.place_part, pg_temp.place_found');
  // Meridian, township, range and section number of every regular section id.
  await db.query(
    `CREATE TEMP TABLE place_grid AS
     SELECT substr(plss_id, 3, 12) || substr(section_id, 18, 2) AS key, section_id, state::text AS state
       FROM land.section WHERE length(section_id) = 20 AND length(plss_id) = 15`
  );
  await db.query('CREATE INDEX ON place_grid (key)');
  await db.query('ANALYZE place_grid');
  // Every township the grid holds, sectioned or not.
  await db.query(
    `CREATE TEMP TABLE place_township AS
     SELECT DISTINCT substr(plss_id, 3, 12) AS key, state::text AS state
       FROM (SELECT plss_id, state FROM land.township UNION ALL SELECT plss_id, state FROM land.section) AS held
      WHERE length(plss_id) = 15`
  );
  await db.query('CREATE INDEX ON place_township (key)');
  await db.query('ANALYZE place_township');
  // Oregon's office also files Washington's claims.
  await db.query(
    `CREATE TEMP TABLE place_claim AS
     SELECT serial_number, land_description,
            array_remove(ARRAY[geo_state::text, left(serial_number, 2),
              CASE WHEN 'OR' IN (geo_state, left(serial_number, 2)) THEN 'WA' END], NULL) AS states
       FROM claims.claim WHERE is_open AND geom IS NULL`
  );
  await db.query('CREATE UNIQUE INDEX ON place_claim (serial_number)');
  await db.query(
    `CREATE TEMP TABLE place_part (id serial PRIMARY KEY, serial_number text NOT NULL, basis text NOT NULL,
                                   txt text NOT NULL, pieces text[] NOT NULL, pt geometry(Point, 4326))`
  );
  // `pieces`: the quarters named, or the quarter-quarters where the text is that fine.
  const listed = (
    await db.query(
      `SELECT DISTINCT s.subdivision, s.quarters FROM place_claim c JOIN claims.claim_section s USING (serial_number) WHERE s.is_current`
    )
  ).rows.map((r) => {
    const pieces = quarterQuartersOf(r.subdivision);
    const same = String([...new Set(pieces.map((p) => p.slice(-2)))].sort()) === String([...r.quarters].sort());
    return { ...r, pieces: same ? pieces : r.quarters };
  });
  await db.query(
    `INSERT INTO place_part (serial_number, basis, txt, pieces, pt)
     SELECT c.serial_number, 'listed_section', s.mtrs, t.pieces, s.geom
       FROM place_claim c JOIN claims.claim_section s USING (serial_number)
       JOIN jsonb_to_recordset($1::jsonb) AS t (subdivision text, quarters text[], pieces text[]) USING (subdivision, quarters)
      WHERE s.is_current`,
    [JSON.stringify(listed)]
  );
  const described = (
    await db.query('SELECT serial_number, land_description FROM place_claim WHERE land_description IS NOT NULL')
  ).rows.flatMap((r) => sectionsDescribed(r.land_description).map((s) => ({ serial_number: r.serial_number, ...s })));
  await db.query(
    `INSERT INTO place_part (serial_number, basis, txt, pieces)
     SELECT serial_number, 'land_description', text, pieces
       FROM jsonb_to_recordset($1::jsonb) AS t (serial_number text, text text, pieces text[])`,
    [JSON.stringify(described)]
  );
  await db.query('ANALYZE place_part');
}

// Finds the section of each part into place_found (part id, section, reading),
// keeping for each claim only the parts of its best source.
async function findSections(db) {
  await db.query(
    String.raw`CREATE TEMP TABLE place_found AS
     WITH read AS (
       SELECT p.id, p.serial_number, p.basis, c.states,
              regexp_match(p.txt, '^(\d\d) (\d{4})([NS]) (\d{4})([EW]) (\d{3})') AS m
         FROM place_part p JOIN place_claim c USING (serial_number)
     ), way AS (
       -- Each reading of the text whose township exists in the claim's state.
       SELECT r.id, w.way, w.key
         FROM read r
         CROSS JOIN LATERAL (
           SELECT v.way, r.m[1] || v.township || r.m[3] || v.range || r.m[5] AS key
             FROM (VALUES
                    (0, r.m[2], r.m[4]),
                    (1, r.m[2], substr(r.m[4], 2) || '0'),
                    (1, substr(r.m[2], 2) || '0', r.m[4]),
                    (1, substr(r.m[2], 2) || '0', substr(r.m[4], 2) || '0'),
                    -- A half as a decimal.
                    (2, regexp_replace(r.m[2], '5$', '2'), regexp_replace(r.m[4], '5$', '2'))) AS v (way, township, range)
            -- A plain number has a leading zero.
            WHERE CASE v.way WHEN 1 THEN (v.township = r.m[2] OR left(r.m[2], 1) = '0') AND (v.range = r.m[4] OR left(r.m[4], 1) = '0')
                             WHEN 2 THEN (v.township, v.range) <> (r.m[2], r.m[4]) ELSE true END
         ) AS w
        WHERE r.m IS NOT NULL
          AND EXISTS (SELECT 1 FROM place_township t WHERE t.key = w.key AND t.state = ANY (r.states))
     ), township AS (
       -- As written if that township exists; otherwise the other reading, if there is only one.
       SELECT id, min(way) AS way,
              CASE WHEN min(way) = 0 THEN min(key) FILTER (WHERE way = 0)
                   WHEN count(DISTINCT key) = 1 THEN min(key) END AS key
         FROM way GROUP BY id
     ), found AS (
       SELECT r.id, r.serial_number, g.section_id, t.way,
              CASE WHEN r.basis = 'land_description' THEN 1 ELSE 2 END + 2 * t.way AS source
         FROM township t
         JOIN read r USING (id)
         JOIN place_grid g ON g.key = t.key || right(r.m[6], 2) AND g.state = ANY (r.states)
        -- No section has a number over 99: such a text is a mistake, not section 23 of '923'.
        WHERE left(r.m[6], 1) = '0'
     )
     SELECT f.id, f.section_id, (ARRAY['as_written', 'plain_number', 'half_decimal'])[f.way + 1] AS reading
       FROM found f
       JOIN (SELECT serial_number, min(source) AS source FROM found GROUP BY 1) best USING (serial_number, source)`
  );
  await db.query('CREATE INDEX ON place_found (id)');
  // The listing's point, for claims whose text found nothing.
  await db.query(
    `INSERT INTO place_found (id, section_id, reading)
     SELECT p.id, s.section_id, NULL
       FROM place_part p
       JOIN place_claim c USING (serial_number)
       JOIN land.section s ON ST_Contains(s.geom, p.pt) AND s.state::text = ANY (c.states)
      WHERE p.pt IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM place_found f JOIN place_part other USING (id)
                         WHERE other.serial_number = p.serial_number)`
  );
}

// One quarter of a section's extent, or a quarter of that quarter ('SWNE' is the south-west of the north-east).
// A section is close to a square, so this is close to the surveyed part, and is labelled approximate where shown.
const PIECE_BOX = `(
  SELECT ST_MakeEnvelope(x + w * dx, y + h * dy, x + (w + size) * dx, y + (h + size) * dy, 4326)
    FROM (SELECT ST_XMin(s.geom) AS x, ST_YMin(s.geom) AS y, ST_XMax(s.geom) - ST_XMin(s.geom) AS dx, ST_YMax(s.geom) - ST_YMin(s.geom) AS dy,
                 CASE WHEN length(piece) = 4 THEN 0.25 ELSE 0.5 END AS size,
                 CASE WHEN right(piece, 1) = 'E' THEN 0.5 ELSE 0 END + CASE WHEN length(piece) = 4 AND substr(piece, 2, 1) = 'E' THEN 0.25 ELSE 0 END AS w,
                 CASE WHEN left(right(piece, 2), 1) = 'N' THEN 0.5 ELSE 0 END + CASE WHEN length(piece) = 4 AND left(piece, 1) = 'N' THEN 0.25 ELSE 0 END AS h) AS part)`;

async function savePlacements(db) {
  await db.query('DELETE FROM claims.claim_placement');
  const saved = await db.query(
    `WITH named AS (
       SELECT p.serial_number, f.section_id,
              -- A part that names no quarter covers the whole section.
              bool_or(p.pieces = '{}') AS is_whole, coalesce(array_agg(DISTINCT piece) FILTER (WHERE piece IS NOT NULL), '{}') AS pieces,
              CASE WHEN min(f.reading) IS NULL THEN 'listed_point' ELSE min(p.basis) END AS basis, min(f.reading) AS reading
         FROM place_found f
         JOIN place_part p USING (id)
         LEFT JOIN LATERAL unnest(p.pieces) AS piece ON true
        GROUP BY 1, 2
     ), tidy AS (
       SELECT n.*, CASE WHEN is_whole THEN '{}' ELSE ARRAY(
                SELECT q FROM unnest(ARRAY['NE', 'NW', 'SW', 'SE']) AS q WHERE EXISTS (SELECT 1 FROM unnest(pieces) AS t WHERE right(t, 2) = q)) END AS quarters,
              -- Beside its whole quarter, or with its three neighbours, a quarter-quarter says nothing more.
              CASE WHEN is_whole THEN '{}' ELSE ARRAY(
                SELECT t FROM unnest(pieces) AS t WHERE length(t) = 4 AND NOT right(t, 2) = ANY (pieces)
                   AND (SELECT count(*) FROM unnest(pieces) AS o WHERE length(o) = 4 AND right(o, 2) = right(t, 2)) < 4 ORDER BY t) END AS quarter_quarters
         FROM named n
     )
     INSERT INTO claims.claim_placement (serial_number, section_id, quarters, quarter_quarters, basis, reading, geom)
     SELECT k.serial_number, k.section_id, k.quarters, k.quarter_quarters, k.basis, k.reading,
            coalesce(
              -- A part that misses an oddly shaped section leaves the quarters, and those the whole section.
              (SELECT cut FROM (
                 SELECT level, ST_Multi(ST_CollectionExtract(ST_Intersection(s.geom, ST_Union(${PIECE_BOX})), 3)) AS cut
                   FROM (SELECT 1 AS level, unnest(k.quarter_quarters || ARRAY(
                                  SELECT q FROM unnest(k.quarters) AS q WHERE NOT EXISTS (SELECT 1 FROM unnest(k.quarter_quarters) AS t WHERE right(t, 2) = q))) AS piece
                         UNION ALL SELECT 2, unnest(k.quarters)) AS wanted
                  GROUP BY level) AS cuts
                WHERE NOT ST_IsEmpty(cut) ORDER BY level LIMIT 1),
              s.geom)
       FROM tidy k
       JOIN land.section s USING (section_id)`
  );
  return saved.rowCount;
}

// Claims whose own text names a section their shape does not reach. Only texts read as written, on the grid of the claim's state: a
// plain reading can be a mistake of ours. Nearer than NAMED_FROM it is an edge that two maps draw differently.
// One number can stand for several pieces of the grid: a claim on any of them lies where its text says. The rough look comes
// first: of 800,000 sections named, 99 in 100 are at the shape.
const NAMED_FROM = 100; // metres
async function findNamedElsewhere(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.named_text, pg_temp.named_away');
  await db.query(
    `CREATE TEMP TABLE named_text AS
     SELECT DISTINCT c.serial_number, m.r[1] || m.r[2] || m.r[3] || m.r[4] AS key,
            array_remove(ARRAY[c.geo_state::text, left(c.serial_number, 2), CASE WHEN 'OR' IN (c.geo_state, left(c.serial_number, 2)) THEN 'WA' END], NULL) AS states
       FROM claims.claim c CROSS JOIN LATERAL regexp_split_to_table(c.land_description, '\\|') AS part
       CROSS JOIN LATERAL (SELECT regexp_match(trim(part), '^[A-Z]{2} (\\d\\d) (\\d{4}[NS]) (\\d{4}[EW]) 0(\\d\\d)(\\s|$)') AS r) m
      WHERE c.is_open AND c.geom IS NOT NULL AND m.r IS NOT NULL`
  );
  await db.query('ANALYZE named_text');
  await db.query(
    `CREATE TEMP TABLE named_away AS
     SELECT serial_number, section_id, min(metres)::real AS metres FROM (
       SELECT n.serial_number, g.section_id, min(ST_Distance(s.geom::geography, c.geom::geography)) OVER (PARTITION BY n.serial_number, n.key) AS nearest, ST_Distance(s.geom::geography, c.geom::geography) AS metres
         FROM named_text n JOIN place_grid g ON g.key = n.key AND g.state = ANY (n.states)
         JOIN land.section s ON s.section_id = g.section_id JOIN claims.claim c ON c.serial_number = n.serial_number
        WHERE NOT EXISTS (SELECT 1 FROM place_grid h JOIN land.section t ON t.section_id = h.section_id WHERE h.key = n.key AND h.state = ANY (n.states) AND ST_DWithin(t.geom, c.geom, 0.0008))) x
      WHERE nearest >= ${NAMED_FROM} GROUP BY 1, 2`
  );
}

async function countTownships(db) {
  // One township for each active claim, for counting activity.
  await db.query('DELETE FROM claims.claim_township');
  await db.query(
    `INSERT INTO claims.claim_township (serial_number, plss_id, is_placed)
     SELECT c.serial_number, t.plss_id, false
       FROM claims.claim c
       CROSS JOIN LATERAL (SELECT plss_id FROM land.township t
                            WHERE ST_Intersects(t.geom, ST_PointOnSurface(c.geom)) LIMIT 1) t
      WHERE c.is_open AND c.geom IS NOT NULL
     UNION ALL
     SELECT serial_number, plss_id, true
       FROM (SELECT DISTINCT ON (p.serial_number) p.serial_number, s.plss_id
               FROM claims.claim_placement p JOIN land.section s USING (section_id)
              GROUP BY p.serial_number, s.plss_id
              ORDER BY p.serial_number, count(*) DESC, s.plss_id) AS most`
  );
  // A placed claim on sections of two townships counts in both here.
  await db.query('DELETE FROM claims.township_claims');
  await db.query(
    `INSERT INTO claims.township_claims (plss_id, open_claims, placed_claims)
     SELECT plss_id, count(*), count(*) FILTER (WHERE placed)
       FROM (SELECT plss_id, false AS placed FROM claims.claim_township WHERE NOT is_placed
             UNION ALL
             SELECT plss_id, true
               FROM (SELECT DISTINCT s.plss_id, p.serial_number
                       FROM claims.claim_placement p JOIN land.section s USING (section_id)) AS placed_in
            ) AS found (plss_id, placed)
      GROUP BY plss_id`
  );
}

function syncClaimsOnGrid(db) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => {
    const grid = (await db.query('SELECT EXISTS (SELECT 1 FROM land.section) AS loaded')).rows[0];
    if (!grid.loaded) throw new Error('stopped: the grid is not loaded yet. Nothing was changed.');
    await stageParts(db);
    await findSections(db);
    await findNamedElsewhere(db);
    const result = await inTransaction(db, async () => {
      const rows = await savePlacements(db);
      await countTownships(db);
      await db.query('DELETE FROM claims.claim_named_section');
      const named = (await db.query('INSERT INTO claims.claim_named_section SELECT * FROM named_away')).rowCount;
      const tally = (
        await db.query(
          `SELECT count(*)::int AS no_shape,
                  count(*) FILTER (WHERE placed)::int AS placed,
                  count(*) FILTER (WHERE NOT placed AND geo_state = ANY ($1))::int AS left_covered
             FROM (SELECT c.geo_state::text AS geo_state,
                          EXISTS (SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = c.serial_number) AS placed
                     FROM claims.claim c WHERE c.is_open AND c.geom IS NULL) AS t`,
          [await coveredStates(db)]
        )
      ).rows[0];
      const merged = {
        read: tally.no_shape,
        message: count(tally.placed) + ' of ' + count(tally.no_shape) + ' active claims without a shape placed on ' +
          count(rows) + ' sections. Not placed in the covered states: ' + count(tally.left_covered) + '. Sections named in the text of a claim whose shape lies elsewhere: ' + count(named) + '.',
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE place_grid, place_township, place_claim, place_part, place_found, named_text, named_away').catch(() => {});
    await db.query('VACUUM (ANALYZE) claims.claim_placement, claims.claim_named_section, claims.township_claims, claims.claim_township').catch(() => {});
    return result;
  });
}

module.exports = { syncClaimsOnGrid, sectionsDescribed };
