// Vector tiles for the Explorer map, built from the local database only.
'use strict';

const { countsFor, showsUncounted } = require('./scores');

const { RANK } = require('./ranked');
const { townshipName } = require('./township-name');
const { PLACES, NEAR_FROM, FAR_FROM } = require('./samples');
const { GROUND, CLOSED, TODAY, STATES } = require('./falling-open');
const { RING } = require('./sync/targets');
const { dataVersion } = require('./data-version');
const { HOLDS } = require('./waste');

const EXTENT = 4096;
const BUFFER = 64;

// The figures of a cell as tile attributes: s_metal and s_nonmetal for private land over federal minerals
// (missing where minerals are not mapped).
const scoreColumns = (level, id) => `
  (SELECT jsonb_build_object('s_metal', round(e.split_metal)::int, 's_nonmetal', round(e.split_nonmetal)::int)
     FROM app.cell_minerals e WHERE e.grid_level = '${level}' AND e.cell_id = ${id}) AS minerals`;

// How near a piece `o` of open ground lies to the claims entered in each period, 1 to 4 as in c30, whatever room there is so near: d30, d90 ...
const NEARNESS = `(SELECT coalesce(jsonb_object_agg('d' || k.days, ${RING('k.metres')}), '{}') FROM app.section_close k WHERE k.section_id = o.section_id AND k.part = o.part)`;

// Each layer: the zoom levels it is served at, and SQL giving its rows for one
// tile. In the SQL, `box` is the tile's area in the stored coordinates, and
// `shape(x)` cuts the stored shape `x` to the tile. Below `detailFrom`, shapes
// are simplified to about half a pixel first.
// Who leads the claim (the company, or the name of a claimant linked to none), and in the states the app covers, as in its counts,
// the day BLM entered it (0 where that is not known), the day it was located and, where its payment is overdue, the day it was due. In days since 1970.
const CLAIM = `coalesce(o.tier, 'none') AS tier, CASE WHEN c.geo_state = ANY (${STATES}) THEN coalesce((c.blm_created AT TIME ZONE 'UTC')::date - DATE '1970-01-01', 0) END AS entered, o.company_id AS company, CASE WHEN o.company_id IS NULL AND NOT a.is_masked THEN a.name_norm END AS holder,
  CASE WHEN c.geo_state = ANY (${STATES}) THEN o.location_date - DATE '1970-01-01' END AS located,
  CASE WHEN c.geo_state = ANY (${STATES}) AND o.next_payment_due < ${TODAY} THEN o.next_payment_due - DATE '1970-01-01' END AS due`;
const OWNER = 'LEFT JOIN claims.claim_owner o USING (serial_number) LEFT JOIN claims.claimant a ON a.id = o.claimant_id';
// The ground of closed claims, each shape once: whether active claims lie on it now, and when the last claim of any kind, lode, placer or site closed.
const FALLEN = `SELECT k.geom, ${GROUND} AS ground, ${[['day', 'true'], ['lode', "k.claim_type = 'lode'"], ['placer', "k.claim_type = 'placer'"], ['site', "k.claim_type IN ('mill site', 'tunnel site')"]]
  .map(([name, is]) => `max(k.closed_about) FILTER (WHERE ${is}) - DATE '1970-01-01' AS ${name}`).join(', ')}
  FROM claims.closed_claim k, tile WHERE k.geom && tile.box AND ${CLOSED} GROUP BY k.geom, 2`;
const PAST = "SELECT c.geom, c.named - DATE '1970-01-01' AS named, c.hidden - DATE '1970-01-01' AS hidden FROM app.past_cell c, tile WHERE c.geom && tile.box";
// What of that ground `x` is likely open, with its columns. `holds` as in section-target.
const openOf = (shape, ground, columns) => {
  const cut = (open) => shape(`CASE WHEN ST_CoveredBy(x.geom, ${open}) THEN x.geom ELSE ST_CollectionExtract(ST_Intersection(x.geom, ${open}), 3) END`);
  return `WITH x AS MATERIALIZED (${ground})
    SELECT ${cut('o.geom')} AS geom, o.part, CASE WHEN o.geom_nm IS NULL AND o.acres_nm > 0 THEN 'both' ELSE 'metal' END AS holds, ${columns}
      FROM x JOIN app.section_open o ON ST_Intersects(o.geom, x.geom), tile
    UNION ALL
    SELECT ${cut('o.geom_nm')}, o.part, 'other', ${columns}
      FROM x JOIN app.section_open o ON o.geom && x.geom AND ST_Intersects(o.geom_nm, x.geom), tile WHERE o.geom_nm IS NOT NULL`;
};
const LAYERS = {
  states: {
    minzoom: 0, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('s.geom')} AS geom, s.code, s.name,
                            s.code = ANY (string_to_array((SELECT value FROM meta.setting WHERE key = 'states'), ',')) AS covered
                       FROM land.state s, tile WHERE s.geom && tile.box`,
  },
  // Active claims per township, for zoom levels where single claims are too many.
  'claim-density': {
    minzoom: 3, maxzoom: 9, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, t.plss_id, ${townshipName('t.label')} AS label, n.open_claims, n.placed_claims
                       FROM claims.township_claims n JOIN land.township t USING (plss_id), tile
                      WHERE t.geom && tile.box`,
  },
  // Every township that holds an active or a closed claim: Falling open zoomed out, coloured by the counts of /api/explorer/falling.
  'claim-townships': {
    minzoom: 3, maxzoom: 9, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, t.plss_id, ${townshipName('t.label')} AS label
                       FROM land.township t, tile
                      WHERE t.geom && tile.box
                        AND (EXISTS (SELECT 1 FROM claims.township_claims n WHERE n.plss_id = t.plss_id)
                          OR EXISTS (SELECT 1 FROM claims.township_closed k WHERE k.plss_id = t.plss_id))`,
  },
  'falling-ground': {
    minzoom: 9, detailFrom: 9,
    sql: (shape) => `SELECT ${shape('x.geom')} AS geom, x.ground, x.day, x.lode, x.placer, x.site FROM (${FALLEN}) x, tile`,
  },
  'falling-open': {
    minzoom: 10, detailFrom: 10,
    sql: (shape) => openOf(shape, FALLEN, 'x.ground, x.day, x.lode, x.placer, x.site'),
  },
  claims: {
    minzoom: 10, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('c.geom')} AS geom, c.serial_number, c.claim_name, c.claim_type, ${CLAIM}
                       FROM claims.claim c ${OWNER}, tile WHERE c.is_open AND c.geom && tile.box`,
  },
  // Claims without a shape of their own, on the section their description names.
  'placed-claims': {
    minzoom: 10, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('p.geom')} AS geom, p.serial_number, p.section_id, p.basis, c.claim_name, c.claim_type, ${CLAIM}
                       FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) ${OWNER}, tile
                      WHERE c.is_open AND p.geom && tile.box`,
  },
  surface: {
    minzoom: 7, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('s.geom')} AS geom, s.agency_code, s.land_class
                       FROM land.surface s, tile WHERE s.geom && tile.box`,
  },
  designations: {
    minzoom: 5, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('d.geom')} AS geom, d.kind, d.name, d.agency, d.closes_land
                       FROM land.designation d, tile WHERE d.plat_note IS NULL AND (d.closes_land OR d.kind = 'wilderness_study_area') AND d.geom && tile.box`,
  },
  // Only the cases that close land, or whose effect is not decided.
  withdrawals: {
    minzoom: 7, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('w.geom')} AS geom, w.case_number, w.case_name, w.product_code, w.disposition,
                            coalesce(w.effect::text, 'undecided') AS effect
                       FROM land.withdrawal w, tile
                      WHERE w.is_current AND w.effect IS DISTINCT FROM 'open' AND w.geom && tile.box`,
  },
  // In force and leaving the land open. The historic Status Records cover most of the West: the report counts them.
  'open-withdrawals': {
    minzoom: 7, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('w.geom')} AS geom, w.case_number, w.case_name
                       FROM land.withdrawal w, tile
                      WHERE w.is_current AND w.effect = 'open' AND w.disposition IS DISTINCT FROM 'Status Record' AND w.plat_note IS NULL AND w.geom && tile.box`,
  },
  // Counted as open, but an order or the Master Title Plat may close it: drawn over the map as a warning.
  'plat-check': {
    minzoom: 5, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('w.geom')} AS geom, w.case_number, w.plat_effect
                       FROM land.withdrawal w, tile
                      WHERE w.is_current AND w.plat_note IS NOT NULL AND w.geom && tile.box
                     UNION ALL
                     SELECT ${shape('d.geom')}, d.name, 'closes'
                       FROM land.designation d, tile WHERE d.plat_note IS NOT NULL AND d.geom && tile.box`,
  },
  townships: {
    minzoom: 8, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, t.plss_id, ${townshipName('t.label')} AS label
                       FROM land.township t, tile WHERE t.geom && tile.box`,
  },
  sections: {
    minzoom: 11, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('s.geom')} AS geom, s.section_id, s.plss_id, s.label, s.is_surveyed
                       FROM land.section s, tile WHERE s.geom && tile.box`,
  },
  // Where the name of a township stands: once in its middle, and closer in, where the middle can be off the screen, at two, four and nine
  // corners of its sections, clear of their numbers.
  'township-names': {
    minzoom: 10, detailFrom: 10,
    sql: (shape, z) => `SELECT ${shape('p.at')} AS geom, ${townshipName('t.label')} AS label
                          FROM land.township t CROSS JOIN tile CROSS JOIN LATERAL (
                            SELECT ST_PointOnSurface(t.geom) AS inside, ST_XMin(t.geom) AS x, ST_YMin(t.geom) AS y, ST_XMax(t.geom) - ST_XMin(t.geom) AS w, ST_YMax(t.geom) - ST_YMin(t.geom) AS h) b
                          CROSS JOIN LATERAL (${z < 12 ? 'SELECT b.inside AS at' : `
                            SELECT unnest(coalesce(array_agg(q.at) FILTER (WHERE ST_Intersects(t.geom, q.at)), ARRAY[b.inside])) AS at
                              FROM (SELECT ST_SetSRID(ST_MakePoint(b.x + b.w * i / 6.0, b.y + b.h * j / 6.0), 4326) AS at
                                      ${z < 14 ? `FROM unnest('{2,4}'::int[]) i, unnest('{2,4}'::int[]) j WHERE ${z < 13 ? 'i = j' : 'true'}` : "FROM unnest('{1,3,5}'::int[]) i, unnest('{1,3,5}'::int[]) j"}) q`}) p
                         WHERE t.geom && tile.box AND p.at && tile.box`,
  },
  'township-scores': {
    minzoom: 3, maxzoom: 10, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, t.plss_id, ${scoreColumns('township', 't.plss_id')},
                            -- g_au, g_ag ...: the geochemistry figure. Missing where there are too few samples: that is not zero.
                            (SELECT jsonb_object_agg('g_' || g.commodity_code, round(g.score)::int) FROM app.township_geochem g JOIN app.commodity_shown c ON c.code = g.commodity_code
                              WHERE g.plss_id = t.plss_id AND g.score IS NOT NULL) AS geochem
                       FROM land.township t, tile
                      WHERE t.geom && tile.box`,
  },
  'section-scores': {
    minzoom: 11, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('s.geom')} AS geom, s.section_id, ${scoreColumns('section', 's.section_id')}
                       FROM land.section s, tile
                      WHERE s.geom && tile.box`,
  },
  // Ranked ground, zoomed out: the attributes of app.township_target.
  'township-target': {
    minzoom: 3, maxzoom: 9, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, t.plss_id, g.found
                       FROM app.township_target g JOIN land.township t USING (plss_id), tile WHERE t.geom && tile.box`,
  },
  // The open ground itself, with the attributes of app.section_target. `holds`: open to metals only, to the rest only, or to both.
  'section-target': {
    minzoom: 10, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('o.geom')} AS geom, o.section_id, o.part, CASE WHEN o.geom_nm IS NULL AND o.acres_nm > 0 THEN 'both' ELSE 'metal' END AS holds, g.found || ${NEARNESS} AS found
                       FROM app.section_open o JOIN app.section_target g USING (section_id, part), tile WHERE o.geom && tile.box
                     UNION ALL
                     SELECT ${shape('o.geom_nm')}, o.section_id, o.part, 'other', g.found || ${NEARNESS}
                       FROM app.section_open o JOIN app.section_target g USING (section_id, part), tile WHERE o.geom_nm IS NOT NULL AND o.geom && tile.box`,
  },
  // Open ground and lands: per township zoomed out, then the ground itself with its manager.
  'township-open': {
    minzoom: 3, maxzoom: 7, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, o.agency_code, ceil(o.open)::int AS open, ceil(o.open_nm)::int AS open_nm /* a little is not none */
                       FROM app.township_open o JOIN land.township t USING (plss_id), tile WHERE t.geom && tile.box`,
  },
  // `holds` as in section-target.
  'open-ground': {
    minzoom: 8, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('coalesce(m.geom, o.geom)')} AS geom, o.part, m.agency_code, CASE WHEN o.geom_nm IS NULL AND o.acres_nm > 0 THEN 'both' ELSE 'metal' END AS holds
                       FROM app.section_open o JOIN app.open_manager m USING (section_id, part), tile WHERE o.geom && tile.box
                     UNION ALL
                     SELECT ${shape('CASE WHEN m.geom IS NULL THEN o.geom_nm ELSE ST_CollectionExtract(ST_Intersection(m.geom, o.geom_nm), 3) END')}, o.part, m.agency_code, 'other'
                       FROM app.section_open o JOIN app.open_manager m USING (section_id, part), tile WHERE o.geom_nm IS NOT NULL AND o.geom && tile.box`,
  },
  // The areas set apart, whole: land.designation holds them cut up.
  'named-areas': {
    minzoom: 3, detailFrom: 12,
    sql: (shape, z) => `SELECT ${shape('a.geom')} AS geom, a.kind, a.status, a.name FROM app.named_area a, tile WHERE a.geom && tile.box AND a.acres >= ${z < 5 ? 20000 : 0}`,
  },
  // Where their names go: zoomed out only those of the larger ones. Zoomed in, in the tile of its point and wherever an area fills enough of a tile.
  'area-names': {
    minzoom: 3, detailFrom: 3,
    sql: (shape, z) => (z < 10
      ? `SELECT ${shape('a.at')} AS geom, a.status, a.label, a.acres FROM app.named_area a, tile WHERE a.label IS NOT NULL AND a.acres >= ${{ 3: 500000, 4: 300000, 5: 150000, 6: 60000, 7: 15000, 8: 3000 }[z] ?? 0} AND a.at && tile.box`
      : `SELECT ${shape('ST_PointOnSurface(c.g)')} AS geom, c.status, c.label, c.acres
           FROM (SELECT a.status, a.label, a.acres, a.at && e.b AS home, ST_Area(a.geom) AS area, e.b, ST_ClipByBox2D(a.geom, e.b::box2d) AS g
                   FROM app.named_area a, (SELECT ST_Envelope(ST_Transform(edge, 4326)) AS b FROM tile) e WHERE a.label IS NOT NULL AND a.geom && e.b) c, tile
          WHERE NOT ST_IsEmpty(c.g) AND (c.home OR ST_Area(c.g) > 0.03 * ST_Area(c.b))`),
  },
  // Recent staking: the claims of one holder that touch, for each period of src/sync/staking-groups.js. `newest` is in days since 1970.
  'staking-groups': {
    minzoom: 6, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('g.geom')} AS geom, g.id, g.days, g.kind, g.newest - DATE '1970-01-01' AS newest FROM app.staking_group g, tile WHERE g.geom && tile.box`,
  },
  // Closed claims: the quarter sections they lay on, and further out the townships. `named` and `hidden` are the last closing of a holder
  // BLM names and of one it does not, in days since 1970; n0 to n3 and h0 to h3 count the claims for each period of src/sync/past-claims.js.
  'past-ground': {
    minzoom: 9, detailFrom: 9,
    sql: (shape) => `SELECT ${shape('x.geom')} AS geom, x.named, x.hidden FROM (${PAST}) x, tile`,
  },
  'past-open': {
    minzoom: 10, detailFrom: 10,
    sql: (shape) => openOf(shape, PAST, 'x.named, x.hidden'),
  },
  'past-townships': {
    minzoom: 3, maxzoom: 8, detailFrom: 10,
    sql: (shape) => `SELECT ${shape('t.geom')} AS geom, p.last_named - DATE '1970-01-01' AS named, p.last_hidden - DATE '1970-01-01' AS hidden,
                            ${[1, 2, 3, 4].map((i) => `p.named[${i}] AS n${i - 1}, p.hidden[${i}] AS h${i - 1}`).join(', ')}
                       FROM app.past_township p JOIN land.township t USING (plss_id), tile WHERE t.geom && tile.box`,
  },
  // Notices and Plans of Operations that BLM lists, a point for each.
  operations: {
    minzoom: 3, detailFrom: 3,
    sql: (shape) => `SELECT ${shape('ST_PointOnSurface(p.geom)')} AS geom, p.serial_number, p.kind, (p.blm_created AT TIME ZONE 'UTC')::date - DATE '1970-01-01' AS entered,
                            extract(year FROM coalesce(p.effective_date, p.disposition_date))::int AS year
                       FROM claims.operation p, tile WHERE p.is_listed AND p.geom && tile.box`,
  },
  // Mine waste, each pile once: a dot, with its true place (a tile rounds it, far out to another section), with c_au ... for the commodities it can be about, and closer in its outline. `ground`: free, partly or none.
  waste: {
    minzoom: 3, detailFrom: 3,
    sql: (shape) => `SELECT ${shape('w.at')} AS geom, w.id, w.kind, w.ground, w.ground_nm, w.acres, ST_X(w.at) AS lon, ST_Y(w.at) AS lat,
                            ${HOLDS('w')} AS near
                       FROM geo.mine_waste w, tile WHERE w.repeat_of IS NULL AND w.at && tile.box`,
  },
  'waste-shapes': {
    minzoom: 11, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('w.geom')} AS geom, w.id, w.kind, w.ground, w.ground_nm, w.acres,
                            ${HOLDS('w')} AS near
                       FROM geo.mine_waste w, tile WHERE w.repeat_of IS NULL AND w.acres IS NOT NULL AND w.geom && tile.box`,
  },
  // Every section with evidence, open or not: a_au ... is how many kinds agree.
  'section-evidence': {
    minzoom: 10, detailFrom: 11,
    sql: (shape) => `SELECT ${shape('s.geom')} AS geom, s.section_id, x.found
                       FROM app.ranked_section s CROSS JOIN tile CROSS JOIN LATERAL (
                         SELECT jsonb_object_agg('a_' || y.code, y.rank) AS found FROM (
                           SELECT e.commodity_code AS code, ${RANK('e.facts')} AS rank FROM app.section_evidence e WHERE e.section_id = s.section_id) y WHERE y.rank IS NOT NULL) x
                      WHERE s.geom && tile.box AND x.found IS NOT NULL`,
  },
  // Mineral records, with an attribute c_au, c_ag ... for each commodity it counts for, and n_ree ... where it is only shown.
  mrds: {
    minzoom: 8, detailFrom: 8,
    sql: (shape) => `SELECT ${shape('m.geom')} AS geom, m.dep_id, m.site_name, m.dev_status, coalesce(m.deposit_kind, m.repeat_kind) AS deposit_kind, x.shown
                       FROM geo.mrds m CROSS JOIN tile CROSS JOIN LATERAL (
                         SELECT jsonb_object_agg(y.kind || y.code, true) AS shown FROM (
                           SELECT 'c_' AS kind, c.code FROM app.commodity_shown c WHERE ${countsFor('m', 'c')}
                           UNION ALL SELECT 'n_', c.code FROM app.commodity_shown c WHERE ${showsUncounted('m', 'c')}) y) x
                      WHERE m.geom && tile.box AND x.shown IS NOT NULL`,
  },
  // Known deposits, with c_li ... for each commodity they hold.
  deposits: {
    minzoom: 4, detailFrom: 4,
    sql: (shape) => `SELECT ${shape('d.geom')} AS geom, d.name, d.has_resource, coalesce(d.system = 'Placer', false) AS is_placer, x.shown
                       FROM geo.deposit d CROSS JOIN tile CROSS JOIN LATERAL (
                         SELECT jsonb_object_agg('c_' || c.code, true) AS shown FROM geo.deposit_mineral m JOIN app.commodity_shown c ON c.code = m.mineral_code WHERE m.deposit_id = d.id) x
                      WHERE d.geom && tile.box AND x.shown IS NOT NULL`,
  },
  // Who owns the minerals. Only the states of src/sync/mineral-estate.js have any.
  'mineral-estate': {
    minzoom: 8, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('e.geom')} AS geom, e.class
                       FROM land.mineral_estate e, tile WHERE e.class <> 'none' AND e.geom && tile.box`,
  },
  // Analyses of rock and other samples: v_au ... in ppm for each commodity shown, 0 where it was looked for and not found.
  // Of something worked up before it was analysed, the grade says nothing of the ground, so that counts as 0 too.
  assays: {
    minzoom: 8, detailFrom: 8,
    sql: (shape) => `SELECT ${shape('a.geom')} AS geom, a.medium, x.found
                       FROM geo.assay a CROSS JOIN tile CROSS JOIN LATERAL (
                         SELECT jsonb_object_agg('v_' || c.code, CASE WHEN v.kind IN ('value', 'more', 'range') AND a.medium <> 'concentrate' THEN v.ppm ELSE 0 END) AS found
                           FROM geo.assay_value v JOIN app.commodity_shown c ON c.code = v.mineral_code WHERE v.assay_id = a.id) x
                      WHERE NOT a.repeats AND a.geom && tile.box AND x.found IS NOT NULL`,
  },
  // Technical reports, with c_au ... for each commodity they are about.
  reports: {
    minzoom: 5, detailFrom: 5,
    sql: (shape) => `SELECT ${shape('r.geom')} AS geom, r.title, x.shown
                       FROM geo.report r CROSS JOIN tile CROSS JOIN LATERAL (
                         SELECT jsonb_object_agg('c_' || c.code, true) AS shown FROM app.commodity_shown c WHERE c.code = ANY (r.minerals)) x
                      WHERE r.geom && tile.box AND x.shown IS NOT NULL`,
  },
  // Mines at work and drill cores of the Arizona survey, and its districts, whatever commodity is picked.
  'survey-places': {
    minzoom: 5, detailFrom: 5,
    sql: (shape) => `SELECT ${shape('p.geom')} AS geom, p.kind FROM geo.survey_place p, tile WHERE p.geom && tile.box`,
  },
  districts: {
    minzoom: 6, detailFrom: 13,
    sql: (shape) => `SELECT ${shape('d.geom')} AS geom FROM geo.district d, tile WHERE d.geom && tile.box`,
  },
  // Utah's industrial mineral potential, whatever commodity is picked.
  potential: {
    minzoom: 7, detailFrom: 13,
    sql: (shape) => `SELECT ${shape('p.geom')} AS geom, p.what, p.rank FROM geo.potential p, tile WHERE p.geom && tile.box`,
  },
  // Rock units, whole from zoom 9 and simplified before that, without those smaller than a pixel. Cut to the tile first: some have 40,000 corners.
  rocks: {
    minzoom: 3, detailFrom: 9,
    sql: (shape, z) => (z < 9
      ? `SELECT ${shape('r.geom')} AS geom, r.unit AS u FROM geo.rock_far r, tile WHERE r.level = ${z < 7 ? 6 : 8} AND r.size > ${(360 / (512 * 2 ** z)) ** 2} AND r.geom && tile.box`
      : `SELECT ${shape('ST_ClipByBox2D(r.geom, tile.box::box2d)')} AS geom, r.unit AS u FROM geo.rock r, tile WHERE r.geom && tile.box`),
  },
  // Faults of the same maps. Zoomed out only the longer ones, joined end to end.
  faults: {
    minzoom: 3, detailFrom: 9,
    sql: (shape, z) => (z < 9
      ? `SELECT ${shape('f.geom')} AS geom, f.trace, f.is_thrust AS thrust FROM geo.fault_far f, tile WHERE f.km > ${{ 3: 80, 4: 50, 5: 25, 6: 12, 7: 5, 8: 2 }[z]} AND f.geom && tile.box`
      : `SELECT ${shape('f.geom')} AS geom, f.trace, f.is_thrust AS thrust FROM geo.fault f, tile WHERE f.geom && tile.box`),
  },
  'young-faults': {
    minzoom: 6, detailFrom: 12,
    sql: (shape) => `SELECT ${shape('f.geom')} AS geom, f.name, f.trace FROM geo.young_fault f, tile WHERE f.geom && tile.box`,
  },
  // Samples with their place, 0 to 100, among those of their kind and method: r_au, r_ag ... for the commodities on show.
  // Zoomed out only the strongest (src/sync/sample-dots.js).
  samples: {
    minzoom: FAR_FROM, detailFrom: FAR_FROM,
    sql: (shape, z) => (z < NEAR_FROM
      ? `SELECT ${shape('g.geom')} AS geom, g.sample_id::int AS id, g.medium, g.found
           FROM (SELECT f.sample_id, f.medium, f.geom, jsonb_object_agg('r_' || f.mineral_code, f.place) AS found
                   FROM app.sample_far f JOIN app.commodity_shown c ON c.code = f.mineral_code, tile WHERE f.zoom = ${z} AND f.geom && tile.box GROUP BY 1, 2, 3) g, tile`
      : `SELECT ${shape('p.geom')} AS geom, p.id::int AS id, p.medium, f.found
           FROM geo.sample p CROSS JOIN tile CROSS JOIN LATERAL (
             SELECT jsonb_object_agg('r_' || x.code, floor(x.place)::int) AS found FROM ${PLACES} x JOIN app.commodity_shown c ON c.code = x.code) f
          WHERE NOT p.corner_only AND f.found IS NOT NULL AND p.geom && tile.box`),
  },
};

const isTileNumber = (n, z) => Number.isInteger(n) && n >= 0 && n < 2 ** z;

function tileQuery(name, z) {
  const layer = LAYERS[name];
  // Half a pixel of a 256-pixel tile at this zoom, in degrees.
  const tolerance = 360 / (256 * 2 ** z) / 2;
  const simplified = (geom) => (z < layer.detailFrom ? `ST_Simplify(${geom}, ${tolerance}, true)` : geom);
  const shape = (geom) => `ST_AsMVTGeom(ST_Transform(${simplified(geom)}, 3857), tile.edge, ${EXTENT}, ${BUFFER}, true)`;
  return `WITH tile AS (
            SELECT ST_TileEnvelope($1, $2, $3) AS edge,
                   ST_Transform(ST_TileEnvelope($1, $2, $3, margin => ${BUFFER / EXTENT}), 4326) AS box)
          SELECT ST_AsMVT(row, '${name}', ${EXTENT}, 'geom') AS tile
            FROM (${layer.sql(shape, z)}) AS row WHERE row.geom IS NOT NULL`;
}

// Builds tiles and keeps the latest ones in memory. `db` should allow as many
// connections as `concurrent`. A cached tile is dropped once a later sync has
// finished or an edit has changed the map, checked at most every `checkMs`.
function createTiles(db, { maxBytes = 96 * 1024 * 1024, concurrent = 4, checkMs = 10000 } = {}) {
  const cache = new Map(); // key -> Buffer, oldest first
  const pending = new Map(); // key -> { build: Promise, readers: [wanted] }
  let bytes = 0;
  let version = null;
  let checkedAt = 0;
  let running = 0;
  const waiting = [];

  async function refreshVersion() {
    if (Date.now() - checkedAt < checkMs) return;
    checkedAt = Date.now();
    const now = await dataVersion(db);
    if (now !== version) {
      version = now;
      cache.clear();
      bytes = 0;
    }
  }

  // At most `concurrent` tile queries at a time, so a map full of tiles does
  // not hold every connection while other requests wait for one.
  const turn = () => new Promise((resolve) => {
    if (running < concurrent) { running += 1; resolve(); } else waiting.push(resolve);
  });
  const done = () => {
    const next = waiting.shift();
    if (next) next(); else running -= 1;
  };

  function remember(key, tile, builtFor) {
    if (builtFor !== version || tile.length > maxBytes / 8) return;
    cache.set(key, tile);
    bytes += tile.length;
    for (const [oldKey, old] of cache) {
      if (bytes <= maxBytes) break;
      cache.delete(oldKey);
      bytes -= old.length;
    }
  }

  // The tile as a Buffer; empty when the layer has nothing there or is not
  // served at this zoom. Null when there is no such layer or tile. `wanted()`
  // says whether the reader is still waiting when the tile's turn comes.
  // `expected`, when given, is the version the reader's page was told: a newer one than ours is looked up at once.
  async function get(name, z, x, y, wanted = () => true, expected = null) {
    if (!Object.hasOwn(LAYERS, name)) return null;
    if (!Number.isInteger(z) || z < 0 || z > 22 || !isTileNumber(x, z) || !isTileNumber(y, z)) return null;
    const layer = LAYERS[name];
    if (z < layer.minzoom || z > (layer.maxzoom ?? 22)) return Buffer.alloc(0);
    if (expected !== null && expected !== version) checkedAt = 0;
    await refreshVersion();
    const key = name + '/' + z + '/' + x + '/' + y;
    const kept = cache.get(key);
    if (kept) {
      cache.delete(key); // moves it to the newest end
      cache.set(key, kept);
      return kept;
    }
    // Readers of one tile share its build. It is skipped only when every one
    // of them has gone: a reader who came back must not get an empty tile.
    if (pending.has(key)) {
      pending.get(key).readers.push(wanted);
      return pending.get(key).build;
    }
    const readers = [wanted];
    const build = (async () => {
      await turn();
      try {
        if (!readers.some((stillWanted) => stillWanted())) return Buffer.alloc(0);
        const builtFor = version;
        const { rows } = await db.query(tileQuery(name, z), [z, x, y]);
        const tile = rows[0].tile ?? Buffer.alloc(0);
        remember(key, tile, builtFor);
        return tile;
      } finally {
        done();
        pending.delete(key);
      }
    })();
    pending.set(key, { build, readers });
    return build;
  }

  return { get, get cachedBytes() { return bytes; }, get version() { return version; } };
}

// What the map needs to know about each layer.
const layerList = () => Object.entries(LAYERS).map(([name, l]) => ({ name, minzoom: l.minzoom, maxzoom: l.maxzoom ?? null }));

module.exports = { createTiles, dataVersion, layerList, townshipName, LAYERS };
