// What the Explorer page asks for besides tiles, read from the local database only.
'use strict';

const { CLAIMS_DAY } = require('./claims-day');
const { getSetting } = require('./sync/run');
const { readCellScores, countsFor, whyNotFor, showsUncounted } = require('./scores');
const { isBuilt } = require('./sync/targets');
const { readRanked, readEvidenceRules, possibleEvidence, closeAsOf, rankedGround, PERIODS } = require('./ranked');
const { readStakingSetup } = require('./staking');
const { readPastSetup, pastOf } = require('./past');
const { readWasteSetup, wasteAt } = require('./waste');
const { readFallingSetup, fallingAt } = require('./falling-open');
const { landAge } = require('./land-age');
const { mappedStates } = require('./sync/cell-minerals');
const { PATENT_STATES } = require('./sync/mineral-estate');
const { UNMAPPED, unmappedOn } = require('./unmapped');
const { namedOn } = require('./named-claims');
const { near, GRID } = require('./sync/scores');
const { labelOf } = require('./rules-page');
const { TESTED, FAILED, UNTESTED } = require('./sync/geochem');
const { samplesNear } = require('./samples');
const { quartersOf, quarterAt, countsOn, openOn, unshownOn } = require('./quarters');
const { layerList, dataVersion, townshipName } = require('./tiles');
const { keep } = require('./kept');

// A surface manager or designation next door that only shares a boundary
// covers next to nothing of a section.
const MIN_SHARE = 0.001;
// Withdrawals and claims are left out only when they merely touch: a spring
// withdrawn on a quarter acre still closes that ground. Square metres.
const MIN_OVERLAP = 25;

async function readSetup(db) {
  const covered = (await getSetting(db, 'states')).split(',').map((s) => s.trim());
  const commodities = await db.query('SELECT code, name, is_metal, metals_doubt, is_critical, holding, holding_note, followed FROM app.commodity_shown ORDER BY followed DESC, priority, code');
  const extent = (
    await db.query(
      `SELECT ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north
         FROM (SELECT ST_Extent(geom) AS e FROM land.state WHERE code = ANY ($1)) AS x`,
      [covered]
    )
  ).rows[0];
  const claims = await keep(db, 'claims on the map', async () => (
    await db.query(
      `SELECT count(*)::int AS open,
              count(*) FILTER (WHERE c.geom IS NULL)::int AS no_shape,
              count(*) FILTER (WHERE c.geom IS NULL AND EXISTS (
                SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = c.serial_number))::int AS placed
         FROM claims.claim c WHERE c.is_open AND c.geo_state = ANY ($1)`,
      [covered]
    )
  ).rows[0]);
  const hidden = (
    await db.query(
      `SELECT count(*)::int AS n FROM land.withdrawal
        WHERE is_current AND effect IS DISTINCT FROM 'open' AND geom IS NULL`
    )
  ).rows[0].n;
  const age = await landAge(db);
  // The list is of critical minerals: gold, for one, is not on it.
  const inDeposits = (await db.query('SELECT coalesce(array_agg(DISTINCT mineral_code), ARRAY[]::text[]) AS codes FROM geo.deposit_mineral')).rows[0].codes;
  return {
    inDeposits,
    commodities: commodities.rows,
    ranked: { built: await isBuilt(db), asOf: await closeAsOf(db), found: await rankedGround(db), periods: PERIODS, least: Number(await getSetting(db, 'target_min_claims')), leastStaking: Number(await getSetting(db, 'activity_least_claims')), rules: await readEvidenceRules(db), possible: await possibleEvidence(db) },
    staking: await readStakingSetup(db),
    past: await readPastSetup(db),
    waste: await readWasteSetup(db),
    falling: await readFallingSetup(db),
    lands: (await db.query(
      `SELECT EXISTS (SELECT 1 FROM app.open_manager) AS built, ARRAY(SELECT DISTINCT status FROM app.named_area) AS statuses,
              ARRAY(SELECT DISTINCT agency_code FROM app.open_manager WHERE agency_code NOT IN ('BLM', 'USFS')) AS opened`)).rows[0],
    rocks: {
      units: await keep(db, 'rock units', async () => (await db.query('SELECT code, name, age, colour FROM geo.rock_unit u WHERE EXISTS (SELECT 1 FROM geo.rock r WHERE r.unit = u.code) ORDER BY position')).rows),
      young: (await db.query('SELECT EXISTS (SELECT 1 FROM geo.young_fault) AS yes')).rows[0].yes,
    },
    days: Number(await getSetting(db, 'activity_window_days')),
    nearbyKm: Number(await getSetting(db, 'nearby_km')),
    states: covered,
    extent: extent.west === null ? null : [extent.west, extent.south, extent.east, extent.north],
    layers: layerList(),
    version: await dataVersion(db), // in the tile addresses, so the browser drops its own copies too
    // Of those of `patentStates` only what a land patent proves is known.
    mineralStates: (await mappedStates(db)).filter((s) => !PATENT_STATES.includes(s)), patentStates: (await mappedStates(db)).filter((s) => PATENT_STATES.includes(s)),
    geochem: { tested: TESTED, failed: FAILED, untested: UNTESTED, dots: (await db.query('SELECT EXISTS (SELECT 1 FROM app.sample_far) AS yes')).rows[0].yes },
    sampled: (await db.query('SELECT EXISTS (SELECT 1 FROM app.township_geochem) AS yes')).rows[0].yes,
    claims: { ...claims, asOf: age.claims?.at ?? null, days: age.claims?.days ?? 0, isLate: age.claims?.isLate ?? false },
    closures: age.closures, // the oldest copy of the land that is closed
    withdrawalsWithoutShape: hidden,
    // What is high among the analyses shown, per mineral with enough of them.
    assayLevels: Object.fromEntries((await db.query('SELECT mineral_code, high::text::float8 AS high, top::text::float8 AS top FROM app.assay_level' /* the decimals a tile holds */)).rows.map((r) => [r.mineral_code, { high: r.high, top: r.top }])),
  };
}

// Who holds each of the given claims: listed holders, or the inferred owner.
const HOLDERS = `
  SELECT h.serial_number,
         jsonb_agg(jsonb_build_object(
           'name', CASE WHEN a.is_masked THEN (SELECT value FROM meta.setting WHERE key = 'masked_claimant_label') ELSE a.name_raw END,
           'masked', a.is_masked, 'inferred', h.basis = 'inferred', 'confirmed', coalesce(h.inferred_method = 'confirmed', false), 'byOwner', coalesce(h.inferred_method IN ('confirmed', 'batch'), false),
           'companyId', CASE WHEN NOT a.is_masked THEN co.id END, 'company', CASE WHEN NOT a.is_masked THEN co.name END, 'norm', CASE WHEN NOT a.is_masked THEN a.name_norm END)
           ORDER BY a.is_masked, a.name_raw) AS holders,
         min(h.location_date)::text AS location_date
    FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id LEFT JOIN claims.company co ON co.id = a.company_id
   WHERE h.is_current AND h.basis IN ('source', 'inferred') AND h.serial_number = ANY ($1)
   GROUP BY h.serial_number`;

async function withHolders(db, claims) {
  if (claims.length === 0) return claims;
  const { rows } = await db.query(HOLDERS, [claims.map((c) => c.serial_number)]);
  const bySerial = new Map(rows.map((r) => [r.serial_number, r]));
  // Those whose holder can be named in a row of the Activity page that is not filed.
  const onActivity = new Set((await db.query(
    `SELECT m.serial_number FROM app.activity_claim m JOIN app.activity a ON a.id = m.activity_id
      WHERE m.kind = 'staking' AND m.serial_number = ANY ($1) AND a.last_day >= ${CLAIMS_DAY} - (SELECT value::int FROM meta.setting WHERE key = 'activity_file_days')`, [claims.map((c) => c.serial_number)]
  )).rows.map((r) => r.serial_number));
  return claims.map((c) => ({
    ...c,
    holders: bySerial.get(c.serial_number)?.holders ?? [],
    location_date: bySerial.get(c.serial_number)?.location_date ?? null,
    can_name: onActivity.has(c.serial_number) && (bySerial.get(c.serial_number)?.holders ?? []).every((h) => h.inferred),
  }));
}

// The rule that rated a withdrawal, and whether the geologist has reviewed it.
const WITHDRAWAL_COLUMNS = `
  w.case_number, w.case_name, w.product_code, w.disposition, w.mineral_segregation,
  coalesce(w.effect::text, 'undecided') AS effect, w.effect_basis, w.outline_from, w.plat_note, w.plat_effect,
  r.product_name,
  CASE w.effect_basis
    WHEN 'case' THEN (SELECT c.reviewed FROM land.withdrawal_case_rule c
                       WHERE c.agency = w.agency AND c.case_number = w.case_number)
    WHEN 'segregation' THEN (SELECT bool_and(s.reviewed)
                               FROM regexp_split_to_table(w.mineral_segregation, ',(?!\\s)') AS part
                               JOIN land.segregation_rule s ON s.term = upper(trim(part)))
    WHEN 'rule' THEN true
    ELSE r.reviewed END IS TRUE AS reviewed`;
const WITHDRAWAL_RULE = `
  LEFT JOIN LATERAL (
    SELECT x.product_name, x.reviewed FROM land.withdrawal_rule x
     WHERE x.agency = w.agency AND x.product_code IN (w.product_code, '*') AND x.disposition IN (w.disposition, '*')
     ORDER BY x.disposition = '*', x.product_code = '*' LIMIT 1) r ON true`;
// The type's own name, also when a rule for any type decided.
const TYPE_NAME = `
  (SELECT x.product_name FROM land.withdrawal_rule x
    WHERE x.agency = w.agency AND x.product_code = w.product_code AND x.product_code <> '*' LIMIT 1) AS type_name`;

// Lets an index find the points: the test of near() starts from the point, which none can serve. No covered state reaches 50 north.
const around = (geom, km) => `ST_Expand(${geom}, ${km} / (111.195 * cos(radians(50))) * 1.01, ${km} / 111.195 * 1.01)`;

// The known deposits near a section, for the commodities shown.
async function nearbyDeposits(db, sectionId, km) {
  const { rows } = await db.query(
    `SELECT x.* FROM (
       SELECT d.id, d.name, d.system, d.kind, d.has_resource AS "hasResource", d.category, d.production, d.resources, d.remarks, d.sources, d.links,
              (SELECT array_agg(m.mineral_code ORDER BY m.mineral_code) FROM geo.deposit_mineral m WHERE m.deposit_id = d.id) AS codes,
              (SELECT string_agg(n.name, ', ' ORDER BY n.name) FROM geo.deposit_mineral m JOIN app.mineral n ON n.code = m.mineral_code WHERE m.deposit_id = d.id) AS minerals,
              (ST_Distance(d.geom::geography, s.geom::geography) / 1000)::float8 AS km
         FROM app.ranked_section s JOIN geo.deposit d ON d.geom && ${around('s.geom', '$2::float8')} AND ${near('d.geom', 's.geom', '$2::float8')}
        WHERE s.section_id = $1) x
      WHERE EXISTS (SELECT 1 FROM app.commodity_shown c WHERE c.code = ANY (x.codes)) ORDER BY NOT x."hasResource", x.km, x.id`,
    [sectionId, km]
  );
  return rows;
}

// The mineral records near a section, inside it first: per commodity the ten nearest that count, with
// how many count in all, then the five nearest that are only shown, with the reason.
async function nearbyMinerals(db, sectionId, km) {
  const { rows } = await db.query(
    `WITH found AS MATERIALIZED (
       SELECT m.*, ST_Distance(m.geom::geography, s.geom::geography) / 1000 AS km
         FROM app.ranked_section s JOIN geo.mrds m ON m.geom && ${around('s.geom', '$2::float8')} AND ${near('m.geom', 's.geom', '$2::float8')}
        WHERE s.section_id = $1 AND NOT m.is_district
     )
, rated AS (
       SELECT c.code AS commodity, NULL AS "whyNot", m.* FROM found m JOIN app.commodity_shown c ON ${countsFor('m', 'c')}
       UNION ALL
       SELECT c.code, ${whyNotFor('m', 'c')}, m.* FROM found m JOIN app.commodity_shown c ON ${showsUncounted('m', 'c')}
     )
     SELECT commodity, "whyNot", total::int, dep_id AS id, site_name AS name, dev_status AS status, url, note, g.geology, g.source AS "geologySource", coalesce(deposit_kind, repeat_kind) AS deposit, km::float8 AS km,
            (SELECT s.title FROM meta.source s WHERE s.code = r.source_code) AS source,
            coalesce(all_commodities, (SELECT string_agg(x.name, ', ' ORDER BY x.line, x.name) FROM geo.mrds_commodity x WHERE x.dep_id = r.dep_id)) AS commodities
       FROM (SELECT *, row_number() OVER (PARTITION BY commodity, "whyNot" IS NULL ORDER BY km, dep_id) AS place, count(*) OVER (PARTITION BY commodity, "whyNot" IS NULL) AS total FROM rated) r
       LEFT JOIN LATERAL (
         -- The geology stands on Utah's own record, and another list's record of the same mine may be the one shown.
         SELECT o.geology, (SELECT s.title FROM meta.source s WHERE s.code = o.source_code) AS source FROM geo.mrds o
          WHERE o.geology IS NOT NULL AND (o.dep_id = coalesce(r.duplicate_of, r.dep_id) OR o.duplicate_of = coalesce(r.duplicate_of, r.dep_id)) ORDER BY o.dep_id <> r.dep_id, o.dep_id LIMIT 1) g ON true
      WHERE place <= CASE WHEN "whyNot" IS NULL THEN 10 ELSE 5 END ORDER BY commodity, "whyNot" IS NOT NULL, place`,
    [sectionId, km]
  );
  return { list: rows.map(({ total, ...r }) => r), counted: new Map(rows.filter((r) => r.whyNot === null).map((r) => [r.commodity, r.total])) };
}

// The geochemistry of a section: the figure of its township, and the samples near it. Of a point where there is no section, the samples only.
async function readGeochem(db, section, here, args, km, clicked) {
  const figures = !section ? [] : (await db.query('SELECT commodity_code AS code, sites, blank_sites AS blanks, score::float8 AS score, top_share::float8 AS "topShare" FROM app.township_geochem WHERE plss_id = $1', [section.plss_id])).rows;
  return { figures, samples: await samplesNear(db, { here, args, km, clicked, around, near }), minSites: Number(await getSetting(db, 'geochem_min_sites')) };
}

// Analyses near a section, per commodity shown: the richest first, as they were taken of what looked best. What was worked up
// before it was analysed comes last, whatever its grade.
const ASSAYS = 10;
async function nearbyAssays(db, sectionId, km) {
  const { rows } = await db.query(
    `WITH near AS MATERIALIZED (
       SELECT a.*, ST_Distance(a.geom::geography, s.geom::geography) / 1000 AS km
         FROM app.ranked_section s JOIN geo.assay a ON a.geom && ${around('s.geom', '$2::float8')} AND ${near('a.geom', 's.geom', '$2::float8')}
        WHERE s.section_id = $1 AND NOT a.repeats
     ), rated AS (
       SELECT v.mineral_code AS commodity, v.kind, v.ppm, v.ppm_to, v.parts, a.*,
              count(*) OVER w AS total, count(*) FILTER (WHERE v.kind IN ('value', 'more', 'range')) OVER w AS hits,
              row_number() OVER (PARTITION BY v.mineral_code ORDER BY v.kind NOT IN ('value', 'more', 'range'), a.medium = 'concentrate', v.ppm DESC NULLS LAST, a.km, a.id) AS rank
         FROM near a JOIN geo.assay_value v ON v.assay_id = a.id JOIN app.commodity_shown c ON c.code = v.mineral_code
       WINDOW w AS (PARTITION BY v.mineral_code)
     )
     SELECT commodity, total::int, hits::int, kind, ppm::float8, ppm_to::float8 AS "ppmTo", parts, id::int, number, medium, place, site, details, collected, in_samples AS "inSamples", km::float8 AS km,
            (SELECT title FROM meta.source WHERE code = source_code) AS source
       FROM rated WHERE rank <= $3 ORDER BY commodity, rank`,
    [sectionId, km, ASSAYS]
  );
  const found = {};
  for (const { commodity, total, hits, ...r } of rows) {
    found[commodity] ??= { total, found: hits, richest: [] };
    if (['value', 'more', 'range'].includes(r.kind)) found[commodity].richest.push(r);
  }
  return found;
}

async function nearbyReports(db, sectionId, km) {
  return (await db.query(
    `SELECT r.id, r.title, r.company, r.commodities, r.minerals AS codes, r.year, r.kind, r.url, (ST_Distance(r.geom::geography, s.geom::geography) / 1000)::float8 AS km
       FROM app.ranked_section s JOIN geo.report r ON r.geom && ${around('s.geom', '$2::float8')} AND ${near('r.geom', 's.geom', '$2::float8')}
      WHERE s.section_id = $1 AND EXISTS (SELECT 1 FROM app.commodity_shown c WHERE c.code = ANY (r.minerals)) ORDER BY r.year DESC NULLS LAST, km, r.id`,
    [sectionId, km]
  )).rows;
}

// Mines at work, and drill cores by project, of a state survey. Whatever commodity is picked.
// `here`: SQL of the ground asked about, a section or a point clicked where there is none.
async function nearbyPlaces(db, here, args, km) {
  const far = '$' + (args.length + 1) + '::float8';
  return (await db.query(
    `SELECT p.kind, p.name, p.company, CASE WHEN p.kind = 'mine' THEN min(p.about) END AS about, count(*)::int AS places, max(p.depth_ft)::float8 AS "deepestFt",
            coalesce((array_agg(p.depth_unsure ORDER BY p.depth_ft DESC NULLS LAST))[1], false) AS "depthUnsure",
            (count(*) FILTER (WHERE p.has_assays))::int AS "withAssays", (min(ST_Distance(p.geom::geography, s.geom::geography)) / 1000)::float8 AS km
       FROM ${here} s JOIN geo.survey_place p ON p.geom && ${around('s.geom', far)} AND ${near('p.geom', 's.geom', far)}
      GROUP BY p.kind, p.name, p.company, CASE WHEN p.kind = 'mine' THEN p.id END ORDER BY p.kind DESC, km, p.name`,
    [...args, km]
  )).rows;
}

async function districtsOf(db, here, args) {
  return (await db.query(
    `SELECT d.name, d.geology, d.model, d.low_confidence AS "lowConfidence"
       FROM ${here} s JOIN geo.district d ON d.geom && s.geom AND ST_Intersects(d.geom, s.geom) AND NOT ST_Touches(d.geom, s.geom)
      ORDER BY d.name NULLS LAST, d.id`,
    args
  )).rows;
}

// Rock units on the section, or at the point where there is none, with the names of the state's own map; and the faults near it.
const FAULT_KM = 1;
async function rocksAt(db, area, args, clicked, argsWithPoint, share, kept) {
  const here = `(SELECT ${area} AS geom)`;
  const rocks = (await db.query(
    `SELECT x.*, u.colour, u.name AS "unitName", coalesce(s.name, u.name) AS name, s.label, coalesce(s.age, u.age) AS age, coalesce(s.about, CASE WHEN s.code IS NULL THEN u.about END) AS about
       FROM (SELECT r.unit, r.source_unit, r.map_id, r.is_doubtful AS "isDoubtful", bool_or(ST_Intersects(r.geom, ${clicked})) AS "atPoint", sum(${share('r.geom')})::float8 AS share
               FROM geo.rock r, ${here} a WHERE r.geom && a.geom AND ST_Intersects(r.geom, a.geom) GROUP BY 1, 2, 3, 4) x
       JOIN geo.rock_unit u ON u.code = x.unit LEFT JOIN geo.rock_source_unit s ON s.code = x.source_unit
      ${kept} ORDER BY share DESC, name`, argsWithPoint)).rows;
  const far = '$' + (args.length + 1) + '::float8';
  const reach = (table) => `${table} f JOIN ${here} a ON f.geom && ${around('a.geom', far)} AND ST_DWithin(f.geom::geography, a.geom::geography, ${far} * 1000)`;
  const km = '(min(ST_Distance(f.geom::geography, a.geom::geography)) / 1000)::float8 AS km';
  const faults = (await db.query(`SELECT f.kind, f.trace, f.is_doubtful AS "isDoubtful", array_agg(DISTINCT f.map_id) AS "mapIds", ${km} FROM ${reach('geo.fault')} GROUP BY 1, 2, 3 ORDER BY km, 1, 2, 3`, [...args, FAULT_KM])).rows;
  const youngFaults = (await db.query(
    `SELECT f.name, f.age, f.slip, f.dip, f.is_doubtful AS "isDoubtful", min(f.url) AS url,
            (array_agg(f.trace ORDER BY f.geom::geography <-> a.geom::geography))[1] AS trace, ${km} FROM ${reach('geo.young_fault')} GROUP BY 1, 2, 3, 4, 5 ORDER BY km, 1`, [...args, FAULT_KM])).rows;
  const maps = (await db.query('SELECT citation, url FROM geo.rock_map WHERE id = ANY ($1) ORDER BY citation', [[...new Set([...rocks.map((r) => r.map_id), ...faults.flatMap((f) => f.mapIds)])]])).rows;
  return { rocks, faults: faults.map(({ mapIds, ...f }) => f), youngFaults, maps, km: FAULT_KM };
}

// Industrial minerals on the section itself, whatever commodity is picked.
async function potentialOf(db, sectionId) {
  return (await db.query(
    `SELECT * FROM (
       SELECT p.what, p.rank, m.holding, string_agg(DISTINCT p.unit, ', ' ORDER BY p.unit) AS units, string_agg(DISTINCT p.reference, '; ' ORDER BY p.reference) AS "references",
              (ST_Area(ST_Intersection(ST_Union(p.geom), s.geom)::geography) / nullif(ST_Area(s.geom::geography), 0))::float8 AS share
         FROM app.ranked_section s JOIN geo.potential p ON ST_Intersects(p.geom, s.geom) JOIN app.mineral m ON m.code = p.mineral_code
        WHERE s.section_id = $1 GROUP BY p.what, p.rank, m.holding, s.geom) x
      WHERE share >= ${MIN_SHARE} ORDER BY rank, share DESC, what`,
    [sectionId]
  )).rows;
}

// Withdrawals that close land, or may, and have no shape, by the township their land description names. BLM often
// names one section for a case of thousands of acres, so they can be neither drawn nor counted.
async function shapelessWithdrawals(db, plssId) {
  const { rows } = await db.query(
    `SELECT w.case_number, w.case_name, coalesce(w.effect::text, 'undecided') AS effect, w.acres::float8 AS acres, w.disposition, w.plat_note, w.plat_effect, ${TYPE_NAME},
            (SELECT array_agg(DISTINCT split_part(trim(p), ' ', 5) ORDER BY split_part(trim(p), ' ', 5))
               FROM regexp_split_to_table(w.land_description, '[|]') AS p WHERE starts_with(trim(p), k.named)) AS sections
       FROM land.withdrawal w,
            (SELECT concat_ws(' ', substr($1, 1, 2), substr($1, 3, 2), substr($1, 5, 5), substr($1, 10, 5)) || ' ' AS named) k
      WHERE ${UNMAPPED} AND strpos(w.land_description, k.named) > 0
      ORDER BY w.acres DESC NULLS LAST, w.case_number`,
    [plssId]
  );
  return rows;
}

// An area whose law may close it, in the form of a withdrawal with the same doubt.
const areaCheck = (d) => ({ case_number: d.name, case_name: d.name, type_name: { acquired_land: 'Acquired land', own_area: 'An area of your own', manager_doubt: 'Land of another manager' }[d.kind] ?? 'Area named by law', disposition: d.law, plat_note: d.plat_note, plat_effect: 'closes', share: d.share });

// What lies on the section at a point: its surface managers, designations,
// withdrawals and claims, each with the share of the section it covers. Where
// no section is loaded, what lies at the point itself.
async function rulesAt(db, area, args) {
  const { rows } = await db.query(
    `WITH a AS (SELECT ${area} AS geom)
     SELECT r.layer, r.category, r.state, r.item, r.setting, r.reason, coalesce(o.level, CASE WHEN r.item <> '' THEN 'special' WHEN r.state <> '' THEN 'state' ELSE 'national' END) AS level
       FROM app.land_rule r LEFT JOIN app.land_area o ON r.layer = 'area' AND o.id::text = r.category
      WHERE ${['surface', 'designation', 'withdrawal'].map((t) => `r.id IN (SELECT x.rule_id FROM land.${t} x, a WHERE x.rule_id IS NOT NULL AND ST_Intersects(x.geom, a.geom) AND (ST_Dimension(a.geom) = 0 OR ST_Dimension(ST_Intersection(x.geom, a.geom)) = 2))`).join(' OR ')}
      ORDER BY r.id`, args);
  return Promise.all(rows.map(async ({ layer, category, state, item, ...r }) => ({ ...r, label: await labelOf(db, { layer, category, state, item }) })));
}

// How many active claims the whole section has, and how much of the quarter lies under the shapes of claims, in percent.
async function claimsAround(db, sectionId, geom) {
  return (await db.query(
    `WITH a AS (SELECT '${geom}'::geometry AS geom, s.geom AS sec FROM app.ranked_section s WHERE s.section_id = $1),
     shapes AS (SELECT c.serial_number, c.geom FROM a JOIN claims.claim c ON c.is_open AND ST_Intersects(c.geom, a.sec) AND ST_Area(ST_Intersection(c.geom, a.sec)::geography) >= ${MIN_OVERLAP}
                UNION ALL SELECT p.serial_number, p.geom FROM claims.claim_placement p JOIN claims.claim c USING (serial_number) WHERE c.is_open AND p.section_id = (SELECT coalesce(cut_from, section_id) FROM app.ranked_section WHERE section_id = $1))
     SELECT (SELECT count(DISTINCT serial_number)::int FROM shapes) AS "claimsOfSection",
            coalesce((SELECT 100 * ST_Area(ST_Intersection(ST_Union(x.geom), (SELECT geom FROM a))::geography) / (SELECT ST_Area(geom::geography) FROM a) FROM (SELECT DISTINCT geom FROM shapes) x, a WHERE ST_Intersects(x.geom, a.geom)), 0)::float8 AS claimed`,
    [sectionId]
  )).rows[0];
}

// `sample`: the one whose dot was clicked. Its own position counts, as a dot on the map is off by up to some hundred metres.
// `part` 'quarter': of the quarter section there, where the section has regular quarters. Evidence, closeness, distances and who held it before stay those of the section.
async function readPlace(db, lon, lat, sample = null, part = 'section') {
  const dot = sample === null ? null : (await db.query('SELECT ST_X(geom) AS lon, ST_Y(geom) AS lat FROM geo.sample WHERE id = $1', [sample])).rows[0];
  if (dot) ({ lon, lat } = dot);
  const pointAt = (i) => 'ST_SetSRID(ST_MakePoint($' + i + '::float8, $' + (i + 1) + '::float8), 4326)';
  const point = pointAt(1);
  const section = (
    await db.query(
      `SELECT s.section_id, s.plss_id, s.label, s.state, s.is_surveyed, s.division_type, s.cut_from, ${townshipName('t.label')} AS township,
              ST_Area(s.geom::geography) / 4046.8564224 AS acres,
              ST_XMin(s.geom) AS west, ST_YMin(s.geom) AS south, ST_XMax(s.geom) AS east, ST_YMax(s.geom) AS north,
              ST_AsGeoJSON(s.geom, 6)::jsonb AS outline
         FROM app.ranked_section s LEFT JOIN land.township t USING (plss_id)
        WHERE ST_Intersects(s.geom, ${point})
        ORDER BY s.section_id IN (SELECT cut_from FROM app.section_square), ST_Area(s.geom) LIMIT 1`,
      [lon, lat]
    )
  ).rows[0] ?? null;
  const named = section && (section.cut_from ?? section.section_id); // the piece in land.section, by which claims, minerals and cells are kept
  const state = (await db.query(`SELECT code, name FROM land.state WHERE ST_Intersects(geom, ${point}) LIMIT 1`, [lon, lat])).rows[0] ?? null;

  const quarter = section && part === 'quarter' ? await quarterAt(db, section, lon, lat) : null;

  // `area` is the section, its quarter, or the point where there is no section. `ground`: the same with the whole section beside it.
  const whole = '(SELECT geom FROM app.ranked_section WHERE section_id = $1)';
  const area = quarter ? `(SELECT '${quarter.geom}'::geometry FROM app.ranked_section WHERE section_id = $1)` : section ? whole : point;
  const ground = `(SELECT ${area} AS geom${quarter ? `, ${whole} AS sec, ST_SetSRID(ST_MakePoint(${Number(lon)}, ${Number(lat)}), 4326) AS at` : ''})`;
  const args = section ? [section.section_id] : [lon, lat];
  // Queries that also need the point clicked.
  const clicked = section ? pointAt(2) : point;
  const askedWhole = [section ? '(SELECT geom FROM app.ranked_section WHERE section_id = $1)' : `(SELECT ${point} AS geom)`, args];
  const argsWithPoint = section ? [section.section_id, lon, lat] : [lon, lat];
  // The share of the section a shape covers; 1 for a point.
  const share = (geom) => (section
    ? `ST_Area(ST_Intersection(${geom}, a.geom)::geography) / nullif(ST_Area(a.geom::geography), 0)`
    : '1::float8');
  const from = (table) => `FROM ${table}, ${ground} a`;
  // What only reaches over the line from the next quarter does not count.
  const counts = (geom) => (quarter ? `AND ${countsOn(geom)}` : '');
  const countsTogether = (geom) => (quarter ? `HAVING ${countsOn(geom, true)}` : '');
  const kept = section ? `WHERE share >= ${MIN_SHARE}` : '';
  const keptIfOverlaps = section ? `WHERE share >= ${MIN_OVERLAP / ((quarter ?? section).acres * 4046.8564224)}` : '';

  const surface = await db.query(
    `SELECT agency_code, land_class, share FROM (
       SELECT s.agency_code, s.land_class, sum(${share('s.geom')}) AS share
         ${from('land.surface s')} WHERE ST_Intersects(s.geom, a.geom) GROUP BY 1, 2 ${countsTogether('s.geom')}) x
     ${kept} ORDER BY share DESC`,
    args
  );
  const designations = await db.query(
    `SELECT kind, name, agency, closes_land, law, plat_note, share FROM (
       SELECT d.kind, d.name, d.agency, d.closes_land, d.law, d.plat_note, sum(${share('d.geom')}) AS share
         ${from('land.designation d')} WHERE ST_Intersects(d.geom, a.geom) GROUP BY 1, 2, 3, 4, 5, 6 ${countsTogether('d.geom')}) x
     ${kept} ORDER BY closes_land DESC, share DESC`,
    args
  );
  const withdrawals = await db.query(
    `SELECT * FROM (
       SELECT ${WITHDRAWAL_COLUMNS}, ${TYPE_NAME}, ${share('w.geom')} AS share
         ${from('land.withdrawal w')} ${WITHDRAWAL_RULE}
        WHERE w.is_current AND ST_Intersects(w.geom, a.geom) ${counts('w.geom')}) x
     ${keptIfOverlaps}
     ORDER BY array_position(ARRAY['closes', 'closes_nonmetallic', 'undecided', 'open'], effect), share DESC`,
    args
  );
  const township = section?.plss_id ?? (
    await db.query(`SELECT plss_id FROM land.township WHERE ST_Intersects(geom, ${point}) ORDER BY plss_id LIMIT 1`, [lon, lat])
  ).rows[0]?.plss_id;
  // `here`: it names this very section, or ground without a number that may be this section.
  const inTownship = township ? await shapelessWithdrawals(db, township) : [];
  const naming = new Set((inTownship.length > 0 && section ? await unmappedOn(db, [named]) : []).map((w) => w.case_number));
  const shapeless = inTownship.map((w) => ({ ...w, here: naming.has(w.case_number) }));
  const claims = await db.query(
    `SELECT * FROM (
       SELECT c.serial_number, c.claim_name, c.claim_type, c.disposition, c.blm_created,
              ST_Intersects(c.geom, ${clicked}) AS at_point, ${share('c.geom')} AS share
         ${from('claims.claim c')} WHERE c.is_open AND ST_Intersects(c.geom, a.geom) ${counts('c.geom')}) x
     ${keptIfOverlaps} ORDER BY at_point DESC, claim_name, serial_number`,
    argsWithPoint
  );
  const placed = await db.query(
    `SELECT * FROM (
       SELECT c.serial_number, c.claim_name, c.claim_type, c.disposition, c.blm_created, p.quarters, p.quarter_quarters, p.basis, p.reading,
              ST_Intersects(p.geom, ${clicked}) AS at_point, ${share('p.geom')} AS share
         ${from('claims.claim_placement p JOIN claims.claim c USING (serial_number)')}
        WHERE c.is_open AND ${section ? `p.section_id = (SELECT coalesce(cut_from, section_id) FROM app.ranked_section WHERE section_id = $1)` : 'ST_Intersects(p.geom, a.geom)'} ${counts('p.geom')}) x
     ORDER BY claim_name, serial_number`,
    argsWithPoint
  );
  // Who owns the minerals, where a map says so.
  const mapped = (await mappedStates(db)).includes(section ? section.state : state?.code);
  const byPatents = mapped && PATENT_STATES.includes(section ? section.state : state?.code);
  const estate = !mapped ? [] : (
    await db.query(
      `SELECT * FROM (SELECT e.class, sum(${share('e.geom')})::float8 AS share ${from('land.mineral_estate e')} WHERE ST_Intersects(e.geom, a.geom) GROUP BY 1 ${countsTogether('e.geom')}) x ${kept} ORDER BY share DESC`,
      args
    )
  ).rows;
  const under = !mapped || !section ? null : (
    await db.query(
      `SELECT split_share::float8 AS split, split_metal::float8 AS metal, split_nonmetal::float8 AS "nonMetal", unshown_share::float8 AS unshown
         FROM app.cell_minerals WHERE grid_level = 'section' AND cell_id = $1`,
      [named]
    )
  ).rows[0] ?? null;
  if (quarter && under && !byPatents) under.unshown = await unshownOn(db, quarter.geom); // the rest of `under` stays that of the section
  // Saved candidates with a cell in this section.
  const candidates = !section ? [] : (
    await db.query(
      `SELECT d.id, d.name, d.status, k.name AS commodity FROM app.candidate d JOIN app.commodity k ON k.code = d.commodity_code
        WHERE d.id IN (SELECT x.candidate_id FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE q.section_id = (SELECT coalesce(cut_from, section_id) FROM app.ranked_section WHERE section_id = $1)${quarter || section.cut_from ? ` AND ST_Intersects(ST_Centroid(q.geom), ${area})` : ''}) ORDER BY d.name, d.id`,
      args
    )
  ).rows;
  const km = Number(await getSetting(db, 'nearby_km'));
  const minerals = section ? await nearbyMinerals(db, section.section_id, km) : { list: [] };
  const scores = section ? await readCellScores(db, section.section_id, km, minerals.counted) : null;
  // The owner's settings from the Rules page that decide anything here.
  const rules = await rulesAt(db, area, args);
  // The open ones are mostly Status Records, dozens to a section: counted, with the first few named.
  const closing = withdrawals.rows.filter((w) => w.effect !== 'open');
  // Ground that may not be open: the share of each that no closure takes already, overlapping parts once.
  const doubts = [...withdrawals.rows.filter((w) => w.effect === 'open' && w.plat_note), ...designations.rows.filter((d) => d.plat_note).map(areaCheck)];
  const inside = (geom) => (section ? `ST_CollectionExtract(ST_Intersection(${geom}, a.geom, ${GRID}), 3)` : 'a.geom');
  const ranked = section ? await readRanked(db, section.section_id) : null;
  if (quarter && ranked) {
    const open = await openOn(db, section.section_id, quarter.geom);
    ranked.sectionParts = ranked.parts;
    // `found` holds the room of the block, and stays that of the section.
    ranked.parts = ranked.parts.flatMap((p) => open.filter((o) => o.part === p.part).map((o) => ({ ...p, ...o })));
  }
  const undecided = doubts.length === 0 ? new Map() : new Map((
    await db.query(
      `WITH a AS (SELECT ${area} AS geom), shut AS (
         SELECT ST_Union(g, ${GRID}) AS g FROM (
           SELECT ${inside('d.geom')} AS g FROM land.designation d, a WHERE d.closes_land AND ST_Intersects(d.geom, a.geom)
           UNION ALL SELECT ${inside('w.geom')} FROM land.withdrawal w, a
             WHERE w.is_current AND (w.effect IS NULL OR w.effect NOT IN ('open', 'closes_nonmetallic')) AND ST_Intersects(w.geom, a.geom)) x
       ), doubt AS (
         SELECT name, ST_Union(g, ${GRID}) AS g FROM (
           SELECT d.name, ${inside('d.geom')} AS g FROM land.designation d, a WHERE d.plat_note IS NOT NULL AND ST_Intersects(d.geom, a.geom)
           UNION ALL SELECT w.case_number, ${inside('w.geom')} FROM land.withdrawal w, a
             WHERE w.is_current AND w.effect = 'open' AND w.plat_note IS NOT NULL AND ST_Intersects(w.geom, a.geom)) x GROUP BY name
       ), rest AS (SELECT name, CASE WHEN shut.g IS NULL THEN doubt.g ELSE ST_Difference(doubt.g, shut.g, ${GRID}) END AS g FROM doubt, shut)
       SELECT name, ${section ? 'least(1, ST_Area(g::geography) / nullif(ST_Area(a.geom::geography), 0))' : 'CASE WHEN ST_IsEmpty(g) THEN 0 ELSE 1 END'}::float8 AS share FROM rest, a`,
      args
    )
  ).rows.map((r) => [r.name, r.share]));
  const platChecks = doubts.map((w) => ({ ...w, share: undecided.get(w.case_number) ?? 0 })).filter((w) => w.share >= MIN_SHARE).sort((x, y) => y.share - x.share);
  const told = new Set(platChecks.map((w) => w.case_number));
  // A doubtful case on ground closed by something else is counted with the open ones, not lost.
  const open = withdrawals.rows.filter((w) => w.effect === 'open' && !told.has(w.case_number));
  if (section) section.hasQuarters = quartersOf(section.outline) !== null;
  return {
    point: { lon, lat },
    state,
    section,
    quarter: quarter && { name: quarter.name, acres: quarter.acres, outline: quarter.outline, ...(await claimsAround(db, section.section_id, quarter.geom)) },
    surface: surface.rows,
    designations: designations.rows.filter((d) => !d.plat_note),
    withdrawals: closing,
    platChecks,
    shapelessWithdrawals: shapeless,
    rules,
    openWithdrawals: {
      count: open.length,
      statusRecords: open.filter((w) => w.disposition === 'Status Record').length,
      first: open, // all of them; the page starts with the first
    },
    claims: await withHolders(db, claims.rows),
    placedClaims: await withHolders(db, placed.rows),
    // Of the whole section, also for a quarter: a claim whose text names another quarter is no less in doubt.
    namedClaims: section ? await withHolders(db, await namedOn(db, named)) : [],
    scores,
    ranked,
    candidates,
    estate: { mapped, byPatents, classes: estate, under },
    geochem: await readGeochem(db, section, ...askedWhole, km, sample),
    minerals: minerals.list,
    deposits: section ? await nearbyDeposits(db, section.section_id, km) : [],
    assays: section ? await nearbyAssays(db, section.section_id, km) : {},
    reports: section ? await nearbyReports(db, section.section_id, km) : [],
    potential: section ? await potentialOf(db, section.section_id) : [],
    past: section ? await pastOf(db, named) : null,
    waste: await wasteAt(db, { area, args, clicked, argsWithPoint, isSection: Boolean(section), parts: quarter && ranked ? ranked.parts : null }),
    falling: await fallingAt(db, ground, args, quarter ? (geom) => `ST_Area(ST_Intersection(${geom}, a.geom)::geography) >= ${MIN_OVERLAP} AND ${countsOn(geom)}` : undefined),
    rocks: await rocksAt(db, area, args, clicked, argsWithPoint, share, kept),
    surveyPlaces: await nearbyPlaces(db, ...askedWhole, km),
    districts: await districtsOf(db, ...askedWhole),
  };
}

// One claim by serial number, with where to show it.
async function readClaim(db, serial) {
  const claim = (
    await db.query(
      `SELECT c.serial_number, c.legacy_serial, c.claim_name, c.claim_type, c.disposition, c.is_open, c.acres,
              c.geo_state, c.blm_created, c.blm_modified, c.land_description, c.geom IS NOT NULL AS has_shape,
              b.west, b.south, b.east, b.north, b.placed
         FROM claims.claim c
         LEFT JOIN LATERAL (
           SELECT ST_XMin(e) AS west, ST_YMin(e) AS south, ST_XMax(e) AS east, ST_YMax(e) AS north, placed
             FROM (SELECT coalesce(c.geom, ST_Collect(p.geom)) AS e, c.geom IS NULL AND count(p.*) > 0 AS placed
                     FROM claims.claim_placement p WHERE p.serial_number = c.serial_number) AS found) b ON true
        WHERE c.serial_number = $1`,
      [serial]
    )
  ).rows[0];
  if (!claim) return null;
  return (await withHolders(db, [claim]))[0];
}

const COVERED = "(SELECT regexp_split_to_array(trim(value), '\\s*,\\s*') FROM meta.setting WHERE key = 'states')::text[]";

// How a serial number is stored, from the ways it is written: 'NV 101302901', 'nmc-0123456', '101302901', 'AKAA 14166'. None for other text.
function serialsOf(text) {
  const m = /^([A-Z]{2,5})?[\s-]*(\d{4,10})$/.exec(String(text ?? '').trim().toUpperCase());
  if (!m) return [];
  if (!m[1]) return m[2].length === 9 ? ['AZ', 'CA', 'CO', 'ID', 'MT', 'NM', 'NV', 'OR', 'UT', 'WA', 'WY'].map((s) => s + m[2]) : [];
  const bare = m[2].replace(/^0+/, '');
  return [...new Set([m[2], bare, bare.padStart(6, '0')].map((n) => m[1] + n))];
}

// Claims by serial number, or by the start of their name whatever its spaces and signs, also those BLM lists as closed; `state`: only
// there. `rank`: -1 the number, 0 the whole name, 1 the start of it; 3 more outside the covered states. Active claims first, then those on the map.
async function findClaims(db, text, state = null) {
  const q = String(text ?? '').trim();
  if (q.length < 2) return [];
  const key = (await db.query('SELECT app.claim_key($1) AS key', [q])).rows[0].key;
  // A name of one letter would be the start of thousands.
  const isIt = (t) => `(${t}.serial_number = ANY ($1) OR replace(${t}.legacy_serial, ' ', '') = ANY ($1) OR app.claim_key(${t}.claim_name) LIKE $2) AND ($4::text IS NULL OR ${t}.geo_state = $4)`;
  const { rows } = await db.query(
    `WITH found AS (
       SELECT c.serial_number, c.legacy_serial, c.claim_name, c.claim_type, c.geo_state, c.is_open, NULL::text AS closed, false AS is_listed_closed, c.geom
         FROM claims.claim c WHERE ${isIt('c')}
       UNION ALL
       SELECT k.serial_number, k.legacy_serial, k.claim_name, k.claim_type, k.geo_state, false, k.closed_about::text, true, k.geom
         FROM claims.closed_claim k WHERE ${isIt('k')} AND NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = k.serial_number)
     ), ranked AS (
       SELECT *, CASE WHEN serial_number = ANY ($1) OR replace(legacy_serial, ' ', '') = ANY ($1) THEN -1
                      ELSE (app.claim_key(claim_name) <> $3)::int + CASE WHEN geo_state = ANY (${COVERED}) THEN 0 ELSE 3 END END AS rank FROM found
     ), best AS (
       SELECT *, geom IS NOT NULL OR (NOT is_listed_closed AND EXISTS (SELECT 1 FROM claims.claim_placement p WHERE p.serial_number = ranked.serial_number)) AS on_map FROM ranked
     )
     SELECT serial_number, claim_name, claim_type, geo_state, is_open, closed, rank, on_map,
            CASE WHEN is_listed_closed THEN ST_XMin(geom) END AS west, CASE WHEN is_listed_closed THEN ST_YMin(geom) END AS south,
            CASE WHEN is_listed_closed THEN ST_XMax(geom) END AS east, CASE WHEN is_listed_closed THEN ST_YMax(geom) END AS north
       FROM best ORDER BY rank, is_open DESC, on_map DESC, claim_name, serial_number LIMIT 20`,
    [[q.toUpperCase(), ...serialsOf(q)], key.length < 2 ? null : key + '%', key, state]
  );
  return rows;
}

module.exports = { COVERED, WITHDRAWAL_COLUMNS, WITHDRAWAL_RULE, TYPE_NAME, readSetup, readPlace, readClaim, findClaims, serialsOf };
