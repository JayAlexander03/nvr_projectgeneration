// The owner's settings over the land layers, made on the Rules page: which ground counts as closed, conditional or open.
//
// The syncs store what the sources and the reading of the laws say. `applyRules` lays the settings over that, in the
// columns every score, map and report reads, and keeps what was there before; `liftRules` puts it back. So a sync
// always compares and replaces the sources' own values (`underRules`), and a setting is never lost to a sync.
//
// National settings come first, then State, then Special ones: the narrower decides. Where different layers lie on the
// same ground the strictest still wins, unless an area of the owner's, or a Special setting marked `whole`, decides the
// ground itself: then what is wider is cut away there. What a law or a treaty closes for good is never opened (LOCKED).
'use strict';

const { inTransaction } = require('./db');

// As in src/sync/scores.js, which needs this file.
const GRID = '1e-9';
const RANK = { national: 1, state: 2, special: 3 };
// The app's own reading of one named area or case: narrower than a State setting, and only a Special one replaces it.
const OWN_READING = 2.5;
// Sources whose every area was read by name.
const READ_BY_NAME = ['usfs_designated', 'las_vegas_disposal'];
const MADE = 'land_rules';

const NOT_FEDERAL = 'Not federal land: a federal mining claim cannot be made there.';
const MILITARY = 'Reserved for the armed forces, and so closed to mining claims.';
const each = (codes, cap) => Object.fromEntries(codes.map((code) => ['BLM:' + code, cap]));
// The most each category may be set to, and why no more. Those left out may be anything.
const CAPS = {
  surface: {
    NPS: ['closed', 'National parks are closed to new claims by law.'], FWS: ['closed', 'Wildlife refuges are closed to new claims.'],
    BIA: ['closed', 'Tribal land is not open to mining claims: its minerals are leased through the tribe.'],
    DOD: ['closed', MILITARY], ARMY: ['closed', MILITARY], USAF: ['closed', MILITARY], USMC: ['closed', MILITARY], NAVY: ['closed', MILITARY],
    ST: ['closed', NOT_FEDERAL + ' States lease their own minerals.'], LG: ['closed', NOT_FEDERAL],
    PVT: ['conditional', 'Private land counts as possible, never as likely open.'],
    BLM: ['open'], USFS: ['open'],
    '*': ['conditional', 'Not managed for mining claims: at most open with a warning.'],
  },
  designation: {
    wilderness: ['closed', 'Closed by the Wilderness Act.'], national_monument: ['closed', 'Closed by the proclamation or law that made each one.'],
    conservation_area: ['closed', 'Closed by the law that made each one.'], wild_scenic_river: ['closed', 'Closed along wild rivers by 16 U.S.C. 1280.'],
    other: ['conditional', 'Closed by the law that made each one: at most Conditional.'],
    '*': ['open'],
  },
  // Withdrawals drawn over the same kinds of land are locked like the land itself.
  withdrawal: {
    ...each(['231501', '231502', '231503', '231505', '231508', '231509', '231510', '231570'], ['closed', 'National parks are closed to new claims by law.']),
    ...each(['231401', '231402', '231404', '231470'], ['closed', 'Wildlife refuges are closed to new claims.']),
    ...each(['231106', '232107'], ['closed', 'Closed by the Wilderness Act.']),
    ...each(['231113', '232109'], ['closed', 'Closed by the proclamation or law that made each monument.']),
    ...each(['231111', '231301', '231304', '231305', '231307', '231308', '231370'], ['closed', 'Tribal land is not open to mining claims.']),
    ...each(['233170', '233200', '233300', '233400'], ['closed', MILITARY]),
    ...each(['231107', '232110'], ['conditional', 'A law closes the wild parts of these rivers: at most Conditional.']),
    '*': ['open'],
  },
  area: { '*': ['open'] },
};
const capOf = (layer, category) => CAPS[layer][category] ?? CAPS[layer]['*'];
const cappedAt = (layer, setting) => Object.entries(CAPS[layer]).filter(([code, [most]]) => most === setting && code !== '*').map(([code]) => code);
const locked = (layer) => cappedAt(layer, 'closed');
const STRICT = ['closed', 'metals', 'conditional', 'open'];
const within = (setting, [most]) => STRICT.indexOf(setting) <= STRICT.indexOf(most);
// What a law closes without being locked: a doubt about that can be set, but not plain open ground. Named areas and
// others set apart by law, and single withdrawals the app closed because of an Act or order.
const READ_CLOSED = `((d.kind = 'other' OR d.source_code = ANY ('{${READ_BY_NAME.join(',')}}')) AND NOT d.made_by_rule AND coalesce((d.was->>'closes_land')::boolean, d.closes_land))`;

const CASE_CLOSED = `EXISTS (SELECT 1 FROM land.withdrawal_case_rule x WHERE x.agency = w.agency AND x.case_number = w.case_number AND x.effect <> 'open')`;

const WHY = 'Set to Conditional on the Rules page: check the Master Title Plat before staking.';

const levelOf = (rule) => (rule.layer === 'area' ? rule.level : rule.item !== '' ? 'special' : rule.state !== '' ? 'state' : 'national');

// The type of a withdrawal `w`, as the rules know it: its product code, but historic entries, pending applications and
// expired ones go by their status, as a rule on a type of withdrawal in force is not meant for them.
const TYPE_KEY = (w) => `(${w}.agency || ':' || CASE WHEN EXISTS (
    SELECT 1 FROM land.withdrawal_rule x WHERE x.agency = ${w}.agency AND x.product_code = '*' AND x.disposition <> '*' AND x.disposition = ${w}.disposition)
  THEN '*' || ${w}.disposition ELSE coalesce(${w}.product_code, '') END)`;

// SQL picking the rows a setting is about. Parameters: $1 category, $2 state, $3 item; '' leaves state or item open.
const inState = (geom) => `($2 = '' OR ST_Intersects((SELECT geom FROM land.state WHERE code = $2), ST_PointOnSurface(${geom})))`;
const SUBJECT = {
  surface: `f.agency_code = $1 AND $3 = '' AND NOT f.made_by_rule AND ${inState('coalesce(f.geom_full, f.geom)')}`,
  designation: `d.kind = $1 AND ($3 = '' OR d.name = $3) AND NOT d.made_by_rule AND ${inState('coalesce(d.geom_full, d.geom)')}`,
  // A single case by its number alone, category 'BLM:case': its type or status can change.
  withdrawal: `CASE WHEN $3 = '' THEN ${TYPE_KEY('w')} = $1 ELSE w.agency = split_part($1, ':', 1) AND w.case_number = $3 END AND ($2 = '' OR w.geo_state = $2) AND w.is_current`,
};

async function readRules(db) {
  const { rows } = await db.query(
    `SELECT r.*, a.level, a.name AS area_name FROM app.land_rule r
       LEFT JOIN app.land_area a ON r.layer = 'area' AND a.id::text = r.category
      WHERE r.layer <> 'area' OR a.removed_at IS NULL ORDER BY r.id`
  );
  return rows.map((r) => ({ ...r, level: levelOf(r) })).sort((a, b) => RANK[a.level] - RANK[b.level] || (a.state !== '') - (b.state !== '') || a.id - b.id);
}

// Puts back what the sources and the laws say.
async function liftRules(db) {
  await db.query('DELETE FROM land.surface WHERE made_by_rule');
  await db.query('DELETE FROM land.designation WHERE made_by_rule');
  await db.query(`UPDATE land.surface SET land_class = was->>'land_class', geom = coalesce(geom_full, geom), geom_full = NULL, was = NULL, rule_id = NULL WHERE was IS NOT NULL`);
  await db.query(
    `UPDATE land.designation SET closes_land = (was->>'closes_land')::boolean, plat_note = was->>'plat_note', geom = coalesce(geom_full, geom),
            geom_full = NULL, was = NULL, rule_id = NULL WHERE was IS NOT NULL`
  );
  await db.query(
    `UPDATE land.withdrawal SET effect = (was->>'effect')::land.withdrawal_effect, effect_basis = was->>'effect_basis', plat_note = was->>'plat_note',
            plat_effect = was->>'plat_effect', geom = coalesce(geom_full, geom), geom_full = NULL, was = NULL, rule_id = NULL WHERE was IS NOT NULL`
  );
}

const KEEP = {
  surface: "coalesce(was, jsonb_build_object('land_class', land_class))",
  designation: "coalesce(was, jsonb_build_object('closes_land', closes_land, 'plat_note', plat_note))",
  withdrawal: "coalesce(was, jsonb_build_object('effect', effect, 'effect_basis', effect_basis, 'plat_note', plat_note, 'plat_effect', plat_effect))",
};

// One setting on the rows it names. National and State ones leave alone what was read by name.
async function setRows(db, r) {
  const wide = r.level !== 'special';
  const note = r.reason || WHY;
  if (r.layer === 'surface') {
    const to = r.setting === 'closed' ? 'excluded' : r.category === 'PVT' ? 'private' : 'open';
    await db.query(`UPDATE land.surface f SET was = ${KEEP.surface}, land_class = $4, rule_id = $5 WHERE ${SUBJECT.surface}`, [r.category, r.state, r.item, to, r.id]);
    return;
  }
  if (r.layer === 'designation') {
    await db.query(
      `UPDATE land.designation d SET was = ${KEEP.designation}, closes_land = $4 = 'closed', plat_note = CASE WHEN $4 = 'conditional' OR ($4 = 'open' AND ${READ_CLOSED}) THEN $6 END, rule_id = $5
        WHERE ${SUBJECT.designation} ${wide ? `AND coalesce(d.source_code, '') <> ALL ('{${READ_BY_NAME.join(',')}}')` : ''}`,
      [r.category, r.state, r.item, r.setting, r.id, note]
    );
    return;
  }
  await db.query(
    `UPDATE land.withdrawal w SET was = ${KEEP.withdrawal}, effect_basis = 'rule', rule_id = $5,
            effect = (CASE $4 WHEN 'closed' THEN 'closes' WHEN 'metals' THEN 'closes_nonmetallic' ELSE 'open' END)::land.withdrawal_effect,
            plat_note = CASE WHEN $4 = 'conditional' OR ($4 = 'open' AND ${CASE_CLOSED}) THEN $6 END,
            -- A case that spares metals is no doubt for them.
            plat_effect = CASE WHEN $4 = 'conditional' OR ($4 = 'open' AND ${CASE_CLOSED}) THEN
              CASE WHEN 'closes_nonmetallic' IN (coalesce(w.was->>'effect', w.effect::text), coalesce(w.was->>'plat_effect', w.plat_effect)) THEN 'closes_nonmetallic' ELSE 'closes' END END
      WHERE ${SUBJECT.withdrawal} ${wide ? "AND coalesce(w.was->>'effect_basis', w.effect_basis) IS DISTINCT FROM 'case'" : ''}`,
    [r.category, r.state, r.item, r.setting, r.id, note]
  );
}

// Which setting a row stands at now; the app's reading of it otherwise.
const rankOf = (t, own) => `coalesce((SELECT CASE WHEN r.layer = 'area' THEN CASE a.level WHEN 'state' THEN 2 ELSE 3 END WHEN r.item <> '' THEN 3 WHEN r.state <> '' THEN 2 ELSE 1 END
  FROM app.land_rule r LEFT JOIN app.land_area a ON r.layer = 'area' AND a.id::text = r.category WHERE r.id = ${t}.rule_id), CASE WHEN ${own} THEN ${OWN_READING} ELSE 1 END)`;

const cutOut = (t) => `ST_Multi(ST_CollectionExtract(ST_Difference(${t}.geom, g.geom, ${GRID}), 3))`;
const cutIn = (t) => `ST_Multi(ST_CollectionExtract(ST_Intersection(${t}.geom, g.geom, ${GRID}), 3))`;
const doubtRows = (from, kind, name) => `
  INSERT INTO land.designation (kind, name, agency, source_code, closes_land, plat_note, rule_id, made_by_rule, geom)
  SELECT * FROM (SELECT ${kind}, ${name}, ${from}`;

// The ground of rule_ground is decided by rule `r`: whatever wider rank closes it, or casts a doubt an open setting removes, is cut away there.
async function decideGround(db, r) {
  const rank = RANK[r.level];
  const open = r.setting === 'open';
  const note = 'Opened on the Rules page by "' + (r.area_name ?? r.item) + '". ' + WHY.replace('Set to Conditional on the Rules page: check', 'Check');
  // The warnings below stand for good; one that another setting left here is not cut away either.
  const d = `ST_Intersects(d.geom, g.geom) AND NOT (d.made_by_rule AND d.kind <> 'own_area') AND (d.closes_land OR ($2 AND d.plat_note IS NOT NULL)) AND d.kind <> ALL ($3) AND d.rule_id IS DISTINCT FROM $4 AND ${rankOf('d', `d.source_code = ANY ('{${READ_BY_NAME.join(',')}}')`)} < $1`;
  const dArgs = [rank, open, locked('designation'), r.id];
  if (open) {
    await db.query(`${doubtRows(`d.agency, '${MADE}', false, $5, $4::int, true, ${cutIn('d')} AS geom`, 'd.kind', 'd.name')}
      FROM land.designation d, pg_temp.rule_ground g WHERE ${d} AND ${READ_CLOSED}) x WHERE NOT ST_IsEmpty(geom)`, [...dArgs, note]);
  }
  await db.query(`UPDATE land.designation d SET was = ${KEEP.designation}, geom_full = coalesce(d.geom_full, d.geom), geom = ${cutOut('d')} FROM pg_temp.rule_ground g WHERE ${d}`, dArgs);
  const w = `w.is_current AND ST_Intersects(w.geom, g.geom) AND (w.effect IS DISTINCT FROM 'open' OR ($2 AND w.plat_note IS NOT NULL)) AND w.rule_id IS DISTINCT FROM $3
        AND ${TYPE_KEY('w')} <> ALL ($4) AND ${rankOf('w', "coalesce(w.was->>'effect_basis', w.effect_basis) = 'case'")} < $1`;
  const wArgs = [rank, open, r.id, locked('withdrawal')];
  if (open) {
    await db.query(`${doubtRows(`w.agency, '${MADE}', false, $5, $3::int, true, ${cutIn('w')} AS geom`, "'other'", "coalesce(w.case_name, 'Withdrawal') || ' (' || w.case_number || ')'")}
      FROM land.withdrawal w, pg_temp.rule_ground g WHERE ${w} AND (${CASE_CLOSED} OR ${TYPE_KEY('w')} = ANY ($6))) x WHERE NOT ST_IsEmpty(geom)`, [...wArgs, note, cappedAt('withdrawal', 'conditional')]);
  }
  await db.query(
    `UPDATE land.withdrawal w SET was = ${KEEP.withdrawal}, geom_full = coalesce(w.geom_full, w.geom), geom = ${cutOut('w')} FROM pg_temp.rule_ground g WHERE ${w}`,
    wArgs
  );
  const f = `f.land_class = 'excluded' AND ST_Intersects(f.geom, g.geom) AND f.agency_code <> ALL ($2) AND ${rankOf('f', 'false')} < $1`;
  const fArgs = [rank, locked('surface')];
  if (open) {
    await db.query(`${doubtRows(`f.agency_code, '${MADE}', false, $4, $3::int, true, ${cutIn('f')} AS geom`, "'manager_doubt'", '$5')}
      FROM land.surface f, pg_temp.rule_ground g WHERE ${f} AND f.agency_code NOT IN ('BLM', 'USFS', 'PVT')) x WHERE NOT ST_IsEmpty(geom)`, [...fArgs, r.id, note, r.area_name ?? r.item]);
  }
  await db.query(
    `INSERT INTO land.surface (agency_code, admin_state, land_class, rule_id, made_by_rule, geom)
     SELECT * FROM (SELECT f.agency_code, f.admin_state, CASE WHEN f.agency_code = 'PVT' THEN 'private' ELSE 'open' END, $3::int, true, ${cutIn('f')} AS geom
       FROM land.surface f, pg_temp.rule_ground g WHERE ${f}) x WHERE NOT ST_IsEmpty(geom)`,
    [...fArgs, r.id]
  );
  await db.query(`UPDATE land.surface f SET was = ${KEEP.surface}, geom_full = coalesce(f.geom_full, f.geom), geom = ${cutOut('f')} FROM pg_temp.rule_ground g WHERE ${f}`, fArgs);
}

// Lays the settings over the land. Call it in a transaction, over land no setting lies on. Returns them.
async function applyRules(db) {
  const rules = await readRules(db);
  const rows = rules.filter((r) => r.layer !== 'area');
  for (const r of rows) await setRows(db, r);
  // Land of another manager counted as open with a warning: the warning, as areas.
  const doubted = rows.filter((r) => r.layer === 'surface' && r.setting === 'conditional' && r.category !== 'PVT');
  for (const r of doubted) {
    await db.query(
      `INSERT INTO land.designation (kind, name, agency, source_code, closes_land, plat_note, rule_id, made_by_rule, geom)
       SELECT 'manager_doubt', $2, f.agency_code, '${MADE}', false, $3, $1, true, f.geom FROM land.surface f WHERE f.rule_id = $1`,
      [r.id, managerName(r.category), r.reason || WHY]
    );
  }
  const areas = rules.filter((r) => r.layer === 'area');
  for (const r of areas) {
    await db.query(
      `INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, plat_note, rule_id, made_by_rule, geom)
       SELECT 'own_area', name, NULL, '${MADE}', $2 = 'closed', law, CASE WHEN $2 = 'conditional' THEN $3 END, $1, true, ST_Multi(piece)
         FROM (SELECT a.name, a.law, ST_Subdivide(a.geom, 256) AS piece FROM app.land_area a WHERE a.id = $4) x WHERE ST_Dimension(piece) = 2`,
      [r.id, r.setting, r.reason || WHY, Number(r.category)]
    );
  }
  for (const level of ['state', 'special']) {
    for (const r of rules.filter((x) => x.level === level && ['open', 'conditional'].includes(x.setting) && (x.layer === 'area' || x.whole))) {
      await db.query('DROP TABLE IF EXISTS pg_temp.rule_ground');
      const ground = r.layer === 'area' ? 'SELECT geom FROM app.land_area WHERE id::text = $1 AND $2::text IS NOT NULL AND $3::text IS NOT NULL'
        : r.layer === 'designation' ? `SELECT d.geom FROM land.designation d WHERE ${SUBJECT.designation}` : `SELECT w.geom FROM land.withdrawal w WHERE w.geom IS NOT NULL AND ${SUBJECT.withdrawal}`;
      // In pieces, so that a large outline does not make every overlay slow; joined, as a row meeting two pieces is changed once only.
      await db.query('CREATE TEMP TABLE rule_ground (geom geometry)');
      await db.query(`INSERT INTO pg_temp.rule_ground SELECT g FROM (SELECT ST_CollectionExtract(ST_Union(geom, ${GRID}), 3) AS g FROM (${ground}) s) u WHERE g IS NOT NULL AND NOT ST_IsEmpty(g)`, [r.category, r.state, r.item]);
      await decideGround(db, r);
    }
  }
  await db.query('DROP TABLE IF EXISTS pg_temp.rule_ground');
  await db.query('UPDATE app.land_rule_state SET applied = revision');
  return rules;
}

// For every sync that stores land: works on what the sources say, then lays the settings over the new rows.
const underRules = (db, work) => inTransaction(db, async () => {
  await liftRules(db);
  const result = await work();
  await applyRules(db);
  return result;
});

// Settings saved but not laid over the land yet, after a step was cut off, say.
async function applyPending(db) {
  const { rows } = await db.query('SELECT revision <> applied AS waiting FROM app.land_rule_state');
  if (rows[0].waiting) await underRules(db, async () => {});
}

const MANAGERS = {
  BLM: 'Bureau of Land Management', USFS: 'Forest Service', PVT: 'Private', UND: 'Undetermined', ST: 'State', NPS: 'National Park Service',
  FWS: 'Fish and Wildlife Service', BIA: 'Bureau of Indian Affairs', DOD: 'Department of Defense', LG: 'Local government', USBR: 'Bureau of Reclamation',
  USACE: 'Army Corps of Engineers', DOE: 'Department of Energy', OTHFE: 'Other federal', ARMY: 'Army', USAF: 'Air Force', USMC: 'Marine Corps', NAVY: 'Navy',
  USDA: 'Department of Agriculture, other than forests', GSA: 'General Services Administration', BPA: 'Bonneville Power Administration', FAA: 'Federal Aviation Administration',
  USCG: 'Coast Guard', VA: 'Veterans Affairs', BOP: 'Bureau of Prisons', DOI: 'Department of the Interior, other', FHA: 'Federal Highway Administration',
};
const managerName = (code) => MANAGERS[code] ?? code;

module.exports = { applyRules, liftRules, underRules, applyPending, readRules, levelOf, capOf, within, managerName, TYPE_KEY, SUBJECT, READ_BY_NAME, READ_CLOSED, CASE_CLOSED };
