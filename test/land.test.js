// Grid, surface, designation and withdrawal syncs against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { syncGrid } = require('../src/sync/grid');
const { syncSurface, syncDesignation, syncAreasByLaw, syncRivers } = require('../src/sync/land-status');
const { syncWithdrawals } = require('../src/sync/withdrawals');
const { DESIGNATIONS } = require('../src/sync/land-status');
const { LAND_INPUTS } = require('../src/sync/scores');
const { STEPS, CLOSURES } = require('../src/sync/steps');
const { createScratchDatabase } = require('./helpers/scratch-database');

const box = (x, y, w = 0.01, h = w) => ({
  type: 'Polygon',
  coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]],
});

// Stands in for the ArcGIS client. `layers` maps the end of a layer address to
// its records; a where clause on PLSSID is honoured, others pass everything.
const source = (layers, { vanished = 0, listed = Infinity } = {}) => {
  const rowsOf = (url, where = '') => {
    const key = Object.keys(layers).find((k) => url.endsWith(k));
    const prefix = /PLSSID LIKE '(..)%'/.exec(where);
    return layers[key].filter((r) => !prefix || r.PLSSID.startsWith(prefix[1]));
  };
  const asked = [];
  return {
    asked,
    findLayer: async (url, pattern) => url + (pattern.test('PLSS Township') ? '/1' : '/2'),
    describeIds: async () => ({ idField: 'OBJECTID' }),
    count: async (url, where) => { asked.push(where); return rowsOf(url, where).length; },
    async readLayer(url, { where, onPage }) {
      const features = rowsOf(url, where).slice(0, listed).map(({ geometry, ...properties }, i) => ({
        properties: { OBJECTID: i + 1, ...properties }, geometry,
      }));
      const kept = features.slice(0, features.length - vanished);
      if (kept.length > 0) await onPage(kept);
      return { expected: features.length, read: kept.length, vanished: Array(vanished).fill(0) };
    },
  };
};

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('land');
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
const statesAre = (list) => db.query("UPDATE meta.setting SET value = $1 WHERE key = 'states'", [list]);
let drafts;
test.beforeEach(async () => {
  // The draft rules that come with the database, kept for the test about them.
  drafts ??= {
    rules: (await db.query('SELECT * FROM land.withdrawal_rule')).rows,
    terms: (await db.query('SELECT * FROM land.segregation_rule')).rows,
    cases: (await db.query('SELECT * FROM land.withdrawal_case_rule')).rows,
  };
  await statesAre('NV');
  await db.query(`TRUNCATE land.township, land.section, land.surface, land.designation, land.withdrawal,
                  land.withdrawal_rule, land.segregation_rule, land.withdrawal_case_rule, meta.sync_run CASCADE`);
});
const rows = async (sql, args) => (await db.query(sql, args)).rows;

const townships = [{ PLSSID: 'NV1', TWNSHPLAB: '1N 1E', geometry: box(-117, 39, 0.1) }];
const section = (over) => ({
  PLSSID: 'NV1', FRSTDIVID: 'NV1SN010', FRSTDIVTYP: 'SN', FRSTDIVLAB: '1', SURVTYPTXT: null, geometry: box(-117, 39), ...over,
});

test('grid: pieces of one section become one cell, blank ids stay apart', async () => {
  const r = await syncGrid(db, source({
    '/1': townships,
    '/2': [
      section(), section({ geometry: box(-116.99, 39) }),
      section({ FRSTDIVID: 'NV1UP020', FRSTDIVTYP: 'UP', FRSTDIVLAB: '2' }),
      section({ FRSTDIVID: 'NV1SN030', SURVTYPTXT: 'Unsurveyed Protracted', FRSTDIVLAB: '3' }),
      section({ FRSTDIVID: ' ' }), section({ FRSTDIVID: null }),
    ],
  }));
  assert.equal(r.status, 'ok');
  assert.match(r.message, /1 townships and 5 sections/);
  const cells = await rows('SELECT section_id AS id, state, is_surveyed AS s, ST_NumGeometries(geom) AS parts, round(ST_Area(geom)::numeric, 6)::text AS area FROM land.section ORDER BY 1');
  assert.deepEqual(cells.find((c) => c.id === 'NV1SN010'), { id: 'NV1SN010', state: 'NV', s: true, parts: 1, area: '0.000200' });
  assert.equal(cells.find((c) => c.id === 'NV1UP020').s, false);
  assert.equal(cells.find((c) => c.id === 'NV1SN030').s, false);
  assert.equal(cells.filter((c) => c.id.startsWith('NV1:')).length, 2);
});

test('grid: a township with sections and no outline gets one, also where BLM filed it under its neighbour', async () => {
  const T = { lone: 'NV210470N0450E0', next: 'NV210470N0460E0', far: 'NV210100N0440E0', part: 'NV210100N0440EU', typo: 'NV210210N0720E0', right: 'NV210210N0072E0', within: 'NV210470N0450EU' };
  const sec = (plss, id, west, size = 0.02) => section({ PLSSID: plss, FRSTDIVID: plss + id, geometry: box(west, 39, size) });
  const r = await syncGrid(db, source({
    '/1': [
      // Two townships in one outline, 0.06 wide each, with the number of one and the name of the other.
      { PLSSID: T.next, TWNSHPLAB: '47N 45E', geometry: box(-117.06, 39, 0.06) }, { PLSSID: T.next, TWNSHPLAB: '47N 46E', geometry: box(-117, 39, 0.06) },
      { PLSSID: T.far, TWNSHPLAB: '10N 44E', geometry: box(-116, 39, 0.1) },
      { PLSSID: T.right, TWNSHPLAB: '21N 7.5E', geometry: box(-115, 39, 0.02) },
    ],
    '/2': [sec(T.lone, 'SN010', -117.06), sec(T.next, 'SN010', -117, 0.06), sec(T.far, 'SN010', -116), sec(T.part, 'UP030', -115.95), sec(T.typo, 'SN010', -115),
      // A second missing one inside the merged outline.
      sec(T.within, 'UP040', -117.02, 0.01)],
  }));
  assert.match(r.message, /^6 townships and 6 sections/);
  const held = Object.fromEntries((await rows('SELECT plss_id, label, state, round(ST_Area(geom)::numeric, 5)::float8 AS area, round(ST_XMin(geom)::numeric, 3)::float8 AS west FROM land.township')).map((t) => [t.plss_id, [t.label, t.area, t.west]]));
  assert.deepEqual(held[T.lone], ['47N 45E', 0.0035, -117.06], 'with its land that has no section');
  assert.deepEqual(held[T.next], ['47N 46E', 0.0036, -117], 'its own land and name');
  assert.deepEqual([held[T.far], held[T.part]], [['10N 44E', 0.0096, -116], ['10N 44E', 0.0004, -115.95]], 'no ground is in two');
  assert.deepEqual([held[T.typo], held[T.right]], [['21N 7.5E', 0.0004, -115], undefined], 'one township, with the better name');
  assert.deepEqual(held[T.within], ['47N 45E', 0.0001, -117.02]);
  assert.equal((await rows('SELECT land.complete_townships() AS n'))[0].n, 0, 'nothing is left to do');
});

test('land layers must be read completely, and may not shrink', async () => {
  const surface = (n) => Array.from({ length: n }, (_, i) => ({ ADMIN_ST: 'NV', ADMIN_AGENCY_CODE: 'BLM', geometry: box(-117 + i * 0.1, 39) }));
  await syncSurface(db, source({ '/1': surface(20) }));
  await assert.rejects(syncSurface(db, source({ '/1': surface(20) }, { vanished: 1 })), /could not be read/);
  await assert.rejects(syncSurface(db, source({ '/1': surface(17) })), /stopped/);
  await assert.rejects(syncSurface(db, source({ '/1': [] })), /no records/);
  assert.equal((await rows('SELECT 1 FROM land.surface')).length, 20);
});

test('surface: classes follow the agreed rules and nothing is lost in cutting', async () => {
  await statesAre('OR,UT,WA');
  const codes = ['BLM', 'USFS', 'PVT', 'UND', 'NPS', 'ST', null];
  const many = { type: 'Polygon', coordinates: [[...Array.from({ length: 1000 }, (_, i) => [
    -110 + Math.cos((i / 1000) * 2 * Math.PI), 40 + Math.sin((i / 1000) * 2 * Math.PI)]), [-109, 40]]] };
  const s = source({ '/1': [
    ...codes.map((c, i) => ({ ADMIN_ST: 'OR', ADMIN_AGENCY_CODE: c, geometry: box(-117 + i, 39) })),
    { ADMIN_ST: 'UT', ADMIN_AGENCY_CODE: 'BLM', geometry: many },
    { ADMIN_ST: 'UT', ADMIN_AGENCY_CODE: 'NPS', geometry: { type: 'MultiPolygon', coordinates: [box(-100, 39).coordinates, box(-99, 39).coordinates] } },
  ] });
  const r = await syncSurface(db, s);
  assert.deepEqual([r.read, r.noShape], [9, 0]);
  assert.equal((await rows("SELECT 1 FROM land.surface WHERE admin_state = 'UT' AND agency_code = 'NPS'")).length, 2);
  assert.doesNotMatch(s.asked[0], /WA/);
  const classes = Object.fromEntries((await rows("SELECT agency_code, land_class FROM land.surface WHERE admin_state = 'OR' ORDER BY 1")).map((r) => [r.agency_code, r.land_class]));
  assert.deepEqual(classes, { BLM: 'open', NPS: 'excluded', PVT: 'private', ST: 'excluded', UND: 'excluded', USFS: 'open' });
  const [cut] = await rows("SELECT count(*)::int AS n, max(ST_NPoints(geom))::int AS corners, sum(ST_Area(geom)) AS area FROM land.surface WHERE admin_state = 'UT' AND agency_code = 'BLM'");
  assert.ok(cut.n > 1 && cut.corners <= 256);
  assert.ok(Math.abs(cut.area - Math.PI) < 0.001);
});

test('designations: study areas stay open, each source replaces only its own', async () => {
  const wild = source({ '/0': [{ NLCS_NAME: 'A', geometry: box(-117, 39) }], '/1': [{ NLCS_NAME: 'B', geometry: box(-116, 39) }] });
  await syncDesignation('blm_wilderness_wsa')(db, wild);
  await syncDesignation('blm_wsa')(db, wild);
  await syncDesignation('blm_wsa')(db, wild);
  await syncDesignation('blm_monuments_nca')(db, source({ '/0': [
    { NCA_NAME: 'X', sma_code: 'BLM_NM', geometry: box(-115, 39) },
    { NCA_NAME: 'Y National Conservation Area', sma_code: null, geometry: box(-114, 39) },
    { NCA_NAME: 'Z Outstanding Natural Area', sma_code: 'BLM_ONA', geometry: box(-113, 39) },
  ] }));
  assert.deepEqual(await rows('SELECT name, kind, closes_land AS c FROM land.designation ORDER BY name'), [
    { name: 'A', kind: 'wilderness', c: true },
    { name: 'B', kind: 'wilderness_study_area', c: false },
    { name: 'X', kind: 'national_monument', c: true },
    { name: 'Y National Conservation Area', kind: 'conservation_area', c: true },
    { name: 'Z Outstanding Natural Area', kind: 'other', c: true },
  ]);
});

const wdl = (nr, type, disp, seg = null, over = {}) => ({
  CSE_NR: nr, CSE_TYPE_NR: type, CSE_DISP: disp, SEG_MIN: seg, GEO_STATE: 'NV', geometry: box(-117, 39), ...over,
});

test('withdrawals: the case field decides, then the rule for type and status', async () => {
  await db.query(`INSERT INTO land.segregation_rule (term, effect) VALUES
    ('LOCATABLE MINERALS', 'closes'), ('NONE', 'open'), ('CLSD-EXCP METALIFRUS MNG', 'closes_nonmetallic'), ('UNKNOWN', NULL)`);
  await db.query(`INSERT INTO land.withdrawal_rule (agency, product_code, disposition, effect, use_segregation) VALUES
    ('BLM', '1', '*', 'open', true), ('BLM', '1', 'Pending', 'closes', true), ('BLM', '2', '*', 'open', false)`);
  const r = await syncWithdrawals(db, source({ '/1': [
    wdl('a', '1', 'Authorized', 'LOCATABLE MINERALS'),
    wdl('b', '1', 'Authorized', 'NONE,Locatable Minerals'),
    wdl('c', '1', 'Authorized', 'CLSD-EXCP METALIFRUS MNG,NONE'),
    wdl('d', '1', 'Authorized'),
    wdl('e', '1', 'Pending', 'UNKNOWN'),
    wdl('f', '2', 'Authorized', 'LOCATABLE MINERALS'),
    wdl('g', '9', 'Authorized'),
    wdl('h', '9', 'Authorized', 'LOCATABLE MINERALS', { geometry: null }),
    wdl('i', '9', 'Authorized', 'NONE,Brand new', { geometry: null }),
  ] }), { date: '2026-12-24' });
  assert.deepEqual(
    (await rows('SELECT case_number AS c, effect AS e, effect_basis AS b FROM land.withdrawal ORDER BY 1')).map((x) => [x.c, x.e, x.b]),
    [['a', 'closes', 'segregation'], ['b', 'closes', 'segregation'], ['c', 'closes_nonmetallic', 'segregation'],
      ['d', 'open', 'type'], ['e', 'closes', 'type'], ['f', 'open', 'type'], ['g', null, null], ['h', 'closes', 'segregation'], ['i', null, null]]
  );
  assert.equal(r.status, 'warning');
  assert.match(r.message, /2 cases have no rule yet/);
  assert.match(r.message, /2 cases that close land, or may close it, have no shape/);
  assert.match(r.message, /without a rule: BRAND NEW/);

  await db.query("INSERT INTO land.withdrawal_rule (agency, product_code, effect) VALUES ('BLM', '9', 'closes')");
  await db.query('SELECT land.apply_withdrawal_rules()');
  assert.equal((await rows("SELECT effect FROM land.withdrawal WHERE case_number = 'g'"))[0].effect, 'closes');
});

test('withdrawals: dropped cases are kept as no longer current, and shapes survive', async () => {
  const all = Array.from({ length: 20 }, (_, i) => wdl('c' + String(i).padStart(2, '0'), '1', 'Authorized'));
  const first = await syncWithdrawals(db, source({ '/1': all }), { date: '2026-12-24' });
  assert.equal(first.new, undefined);
  const next = [{ ...all[0], geometry: null }, ...all.slice(1, 19), wdl('new', '1', 'Authorized')];
  const r = await syncWithdrawals(db, source({ '/1': next }), { date: '2026-12-31' });
  assert.deepEqual([r.new, r.closed], [1, 1]);
  assert.deepEqual(
    await rows("SELECT case_number AS c, is_current AS cur, first_seen::text AS f, last_seen::text AS l, geom IS NOT NULL AS g FROM land.withdrawal WHERE case_number IN ('c00','c19','new') ORDER BY 1"),
    [{ c: 'c00', cur: true, f: '2026-12-24', l: '2026-12-31', g: true },
      { c: 'c19', cur: false, f: '2026-12-24', l: '2026-12-24', g: true },
      { c: 'new', cur: true, f: '2026-12-31', l: '2026-12-31', g: true }]
  );
});

test('withdrawals: the drafted rules follow the agreed decisions', async () => {
  const put = async (table, list) => {
    for (const r of list) {
      const keys = Object.keys(r);
      await db.query(`INSERT INTO ${table} (${keys}) VALUES (${keys.map((_, i) => '$' + (i + 1))})`, Object.values(r));
    }
  };
  await put('land.withdrawal_rule', drafts.rules);
  await put('land.segregation_rule', drafts.terms);
  await put('land.withdrawal_case_rule', drafts.cases);
  const forest = { geometry: box(-117, 39, 0.2) }; // about 380 square kilometres
  const METALS = 'CLSD-EXCP METALIFRUS MNG';
  const cases = [
    ['232113', 'Authorized', 'LOCATABLE MINERALS', 'open', forest],   // the forest itself
    ['232113', 'Authorized', 'LOCATABLE MINERALS', 'closes'],         // a small site inside one
    ['232113', 'Authorized', 'LOCATABLE MINERALS', 'closes', { ...forest, RCRD_ACRS: 1068 }], // small site, drawn large
    ['232113', 'Authorized', 'LOCATABLE MINERALS', 'open', { ...forest, RCRD_ACRS: 1 }],      // placeholder acreage
    ['232113', 'Authorized', null, 'open'],
    ['231170', 'Interim', 'LOCATABLE MINERALS', 'closes'],
    ['231170', 'Interim', 'LOCATABLE MINERALS', 'open', { CSE_NR: 'NVNV105892456' }], // ruled on by itself
    ['232113', 'Pending', null, 'closes'],
    ['231201', 'Pending', 'NONE', 'closes'],                  // pending always closes
    ['231104', 'Pending', METALS, 'closes'],
    ['231201', 'Status Record', null, 'open'],
    ['231104', 'Authorized', METALS, 'closes_nonmetallic'],
    ['231104', 'Authorized', null, 'closes_nonmetallic'],
    ['231201', 'Authorized', null, 'closes'],
    ['231125', 'Authorized', 'NONE', 'open'],
    ['231201', 'Authorized', 'NONE', 'open'],                 // NONE opens, with a warning on a type that closes
    ['234400', 'Authorized', 'NONE', 'open'],
    ['234400', 'Status Record', 'NONE', 'open'],
    ['231126', 'Authorized', 'NONE', 'open'],
    ['231108', 'Authorized', 'NONE', 'open'],
    ['231201', 'Authorized', METALS, 'closes_nonmetallic'],   // every other wording still counts
    ['231201', 'Authorized', 'NONE,' + METALS, 'closes_nonmetallic'],
    ['231170', 'Authorized', 'NONE', 'open', { CSE_NR: 'NMNM106092934' }],
    ['231104', 'Authorized', 'NONE', 'open', { CSE_NR: 'SPARES' }],
    ['231115', 'Authorized', 'ALL MINERALS', 'open', { CSE_NR: 'WYWY105904564' }], // known from an order only
    ['231115', 'Status Record', null, 'open', { CSE_NR: 'COC    001269  05' }],
    ['232111', 'Authorized', 'NONE', 'closes', { CSE_NR: 'COCO106279155' }],
    ['231125', 'Authorized', 'NONE,OTHER OR COMBINATIONS', 'closes'],  // unsettled wording: the type decides
    ['231109', 'Authorized', 'SUBJECT TO SEC.24 OF FPA', 'open'],
    ['231109', 'Authorized', 'SUBJECT TO SEC.24 OF FPA,' + METALS, 'closes_nonmetallic'],
    ['231109', 'Authorized', METALS + ',Something new', 'closes_nonmetallic'],
    ['231105', 'Authorized', 'OPN MIN LSE, CLSD MINING', 'closes'],
    ['999999', 'Authorized', null, null],                     // a type BLM adds later
  ];
  await syncWithdrawals(db, source({ '/1': cases.map(([type, disp, seg, , over], i) => wdl('c' + String(i).padStart(2, '0'), type, disp, seg, over)) }));
  const got = new Map((await rows('SELECT case_number, effect FROM land.withdrawal')).map((r) => [r.case_number, r.effect]));
  cases.forEach((c, i) => {
    const number = c[4]?.CSE_NR ?? 'c' + String(i).padStart(2, '0');
    assert.equal(got.get(number), c[3], c.slice(0, 4).join(' | '));
  });
  // Open ground that may be closed carries the reason: NONE on a type that closes land, and the cases an order closes.
  const doubted = (await rows('SELECT DISTINCT product_code AS p, left(plat_note, 23) AS why FROM land.withdrawal WHERE plat_note IS NOT NULL ORDER BY 1')).map((r) => [r.p, r.why]);
  assert.deepEqual(doubted, [['231104', 'BLM records no closure '], ['231115', 'Public Land Order 4522 '], ['231125', 'BLM records no closure '], ['231126', 'BLM records no closure '], ['231170', 'BLM records no closure '], ['231201', 'BLM records no closure '], ['234400', 'BLM records no closure ']]);
  assert.equal((await rows("SELECT 1 FROM land.withdrawal WHERE plat_note IS NOT NULL AND effect <> 'open'")).length, 0);
  assert.deepEqual((await rows("SELECT case_number AS c FROM land.withdrawal WHERE plat_effect = 'closes_nonmetallic' AND plat_note LIKE '%metals%' ORDER BY 1")).map((r) => r.c), ['NMNM106092934', 'SPARES'], 'open to metals either way');
  // Rare earths and fluorite count as metals there; fluorite with a warning.
  assert.deepEqual((await rows('SELECT code, is_metal, metals_doubt IS NOT NULL AS doubt FROM app.commodity ORDER BY code')).map((r) => [r.code, r.is_metal, r.doubt]),
    [['ag', true, false], ['au', true, false], ['cu', true, false], ['f', true, true], ['ree', true, false]]);
});

test('withdrawals: a case without an outline is drawn from the land its order lists, until BLM publishes one', async () => {
  const [T, NR] = ['WY060180N1060W0', 'WYWY105904564'];
  const [order] = await rows('SELECT sum((SELECT sum(upper(r) - lower(r)) FROM unnest(sections) r))::int AS sections, count(*)::int AS townships FROM land.withdrawal_listed_land');
  assert.deepEqual(order, { sections: 6673, townships: 233 }); // as printed in the Federal Register
  await statesAre('WY');
  await db.query("INSERT INTO land.withdrawal_rule (agency, product_code, effect) VALUES ('BLM', '231115', 'closes')");
  const oilShale = (over) => source({ '/1': [wdl(NR, '231115', 'Authorized', null, { geometry: null, ...over })] });
  const grid = (list) => source({
    '/1': [{ PLSSID: T, TWNSHPLAB: '18N 106W', geometry: box(-109, 41, 0.1) }, { PLSSID: 'WY060010N0600W0', TWNSHPLAB: '1N 60W', geometry: box(-105, 41, 0.1) }],
    '/2': list.map(([p, label, x]) => ({ PLSSID: p, FRSTDIVID: p + 'SN' + label + x, FRSTDIVTYP: 'SN', FRSTDIVLAB: label, geometry: box(x, 41) })),
  });
  const drawn = async () => (await rows('SELECT round(ST_Area(geom)::numeric, 6)::text AS area, outline_from, effect FROM land.withdrawal'))[0];

  // No grid yet, so nothing to draw from.
  assert.match((await syncWithdrawals(db, oilShale())).message, /1 cases that close land, or may close it, have no shape/);
  // The grid draws it: the listed sections of the listed township only, whatever their label.
  await syncGrid(db, grid([[T, '01', -109], [T, '36', -108.99], [T, '37', -108.98], [T, 'LOT', -108.97], ['WY060010N0600W0', '01', -105]]));
  assert.deepEqual(await drawn(), { area: '0.000200', outline_from: 'Public Land Order 4522 (1968, 33 FR 14349)', effect: 'closes' });
  // A new grid draws it again, and a sync that still brings no outline keeps it.
  await syncGrid(db, grid([[T, '01', -109], [T, '02', -108.99], [T, '03', -108.98], [T, 'LOT', -108.97], ['WY060010N0600W0', '01', -105]]));
  assert.equal((await syncWithdrawals(db, oilShale())).status, 'ok');
  assert.equal((await drawn()).area, '0.000300');
  // An outline from BLM wins, and stays.
  await syncWithdrawals(db, oilShale({ geometry: box(-109, 41, 0.05) }));
  await syncWithdrawals(db, oilShale());
  assert.deepEqual(await drawn(), { area: '0.002500', outline_from: null, effect: 'closes' });
});

test('withdrawals: a closing case without a shape is a warning by itself', async () => {
  await db.query("INSERT INTO land.withdrawal_rule (agency, product_code, effect) VALUES ('BLM', '1', 'closes')");
  const r = await syncWithdrawals(db, source({ '/1': [wdl('a', '1', 'Authorized', null, { geometry: null })] }));
  assert.equal(r.status, 'warning');
});

test('withdrawals: repeated or missing case numbers stop the sync', async () => {
  await assert.rejects(syncWithdrawals(db, source({ '/1': [wdl('a', '1', 'Authorized'), wdl('a', '1', 'Authorized')] })), /repeat a case number/);
  await assert.rejects(syncWithdrawals(db, source({ '/1': [wdl(null, '1', 'Authorized')] })), /or have none/);
});

const wilderness = (n, over = {}) => Array.from({ length: n }, (_, i) => ({ NLCS_NAME: 'W' + i, geometry: box(-117 + i * 0.1, 39), ...over }));
const syncWild = (list, options) => syncDesignation('blm_wilderness_wsa')(db, source({ '/0': list }, options));

test('a short id list or a lost shape never replaces stored closures', async () => {
  await syncWild(wilderness(20));
  await assert.rejects(syncWild(wilderness(20), { listed: 0 }), /listed only 0 of its 20/);
  await assert.rejects(syncWild(wilderness(20), { listed: 19 }), /listed only 19/);
  await assert.rejects(syncWild([...wilderness(19), { NLCS_NAME: 'W19', geometry: null }]), /have no shape/);
  assert.equal((await rows('SELECT 1 FROM land.designation')).length, 20);
});

test('designations no longer listed are named in a warning', async () => {
  await syncWild(wilderness(20));
  const r = await syncWild(wilderness(19));
  assert.deepEqual([r.status, r.closed], ['warning', 1]);
  assert.match(r.message, /No longer listed: W19\./);
});

test('forest areas: only what a law closes is closed, a doubt is marked, and a new area is reported', async () => {
  await db.query('DELETE FROM land.area_law');
  await db.query(`INSERT INTO land.area_law (name, title, kind, effect, law, note) VALUES
    ('Shut''s National Monument', 'Shut', 'national_monument', 'closes', 'Law 1', NULL), ('Play National Recreation Area', 'Play', 'recreation_area', 'open', 'Law 2', NULL),
    ('Maybe Game Refuge', 'Maybe', 'other', 'check', 'Law 3', 'A court may.')`);
  const areas = (...names) => source({ '/0': names.map((Unit_Nm, i) => ({ Unit_Nm, geometry: box(-117 + i * 0.1, 39) })) });
  const given = ["Shut's National Monument", 'Play National Recreation Area', 'Maybe Game Refuge'];
  const from = areas(...given, 'Brand New National Monument');
  const r = await syncAreasByLaw(db, from);
  assert.match(from.asked[0], /'Shut''s National Monument'/, 'quotes in a name are doubled');
  assert.deepEqual([r.status, /open until its law is read: Brand New National Monument\./.test(r.message)], ['warning', true]);
  const stored = () => rows('SELECT name, closes_land AS c, law, plat_note AS p FROM land.designation ORDER BY name');
  const expected = [{ name: 'Maybe', c: false, law: 'Law 3', p: 'A court may.' }, { name: 'Shut', c: true, law: 'Law 1', p: null }];
  assert.deepEqual(await stored(), expected);
  // Losing part of an area opens ground: stored as the source has it now, and reported.
  const half = await syncAreasByLaw(db, source({ '/0': given.map((Unit_Nm, i) => ({ Unit_Nm, geometry: box(-117 + i * 0.1, 39, i === 0 ? 0.005 : 0.01, 0.01) })).concat({ Unit_Nm: 'Brand New National Monument', geometry: box(-116, 39) }) }));
  assert.match(half.message, /some ground opened: Shut\./);
  assert.deepEqual(await stored(), expected);
  // A closed area that vanishes from the source is not opened without a decision.
  await assert.rejects(syncAreasByLaw(db, areas(...given.slice(1), 'Brand New National Monument', 'Another National Monument')), /no longer has Shut\./);
  assert.deepEqual(await stored(), expected);
});

test('a one-time copy of a single monument is named by the app, with its law', async () => {
  const from = source({ '/11': [{ geometry: box(-117, 39) }] });
  await syncDesignation('sattitla')(db, from);
  const again = await syncDesignation('sattitla')(db, from);
  assert.deepEqual([again.status, again.message], ['ok', null], 'the same monument is not reported as gone');
  assert.deepEqual(await rows('SELECT name, kind, closes_land AS c, law FROM land.designation'),
    [{ name: 'Sáttítla Highlands National Monument', kind: 'national_monument', c: true, law: 'Proclamation of January 2025 (90 FR 6727)' }]);
});

test('rivers: a wild one closes a quarter mile each side, others only by a law of their own, and the Forest Service decides the class', async () => {
  await db.query('DELETE FROM land.river_law');
  await db.query("INSERT INTO land.river_law (source_code, name, state, law) VALUES ('blm_rivers', 'Own Law Creek', 'OR', 'Law 9')");
  await db.query("INSERT INTO land.river_law (source_code, name, state, closes, law, note) VALUES ('blm_rivers', 'Mislabelled River', 'OR', false, 'Law 8', 'Wrong here.')");
  // About 1 km of river each, along a meridian.
  const line = (x, y = 39) => ({ type: 'LineString', coordinates: [[x, y], [x, y + 0.009]] });
  const lines = (list) => source({ '/0': list.map(([NLCS_NAME, c, geometry]) => ({ NLCS_NAME, ADMIN_ST: 'OR', WSR_CTGY: 'Designated - ' + c, geometry })) });
  const given = [['Loud Wild and Scenic River', 'Wild', line(-117)], ['Calm Creek', 'Recreational', line(-116.9)],
    ['Own Law Creek', 'Scenic', line(-116.8)], ['Swapped River', 'Wild', line(-116.7)], ['Swapped River', 'Wild', line(-116.6)], ['Mislabelled River', 'Wild', line(-116.55)]];
  const forest = (c) => source({ '/0': [
    { Unit_Nm: 'Swapped, Oregon Wild and Scenic River', State_Nm: 'OR', Loc_Ds: c, geometry: box(-116.71, 38.98, 0.02, 0.05) },
    // Another river's corridor, across a wild one where the two meet.
    { Unit_Nm: 'Crossing, Oregon Wild and Scenic River', State_Nm: 'OR', Loc_Ds: 'Scenic', geometry: box(-117.01, 38.98, 0.02, 0.05) },
    { Unit_Nm: 'Deep, Oregon Wild and Scenic River', State_Nm: 'OR', Loc_Ds: 'Wild', geometry: box(-116.5, 39) }] });
  const stored = () => rows(`SELECT name, source_code AS s, law, bool_and(closes_land) AS c, round(sum(ST_Area(geom::geography)) / 1e4)::int AS ha
    FROM land.designation WHERE kind = 'wild_scenic_river' GROUP BY 1, 2, 3 ORDER BY 1`);
  assert.equal((await syncRivers('blm_rivers')(db, lines(given))).status, 'ok');
  const alone = await stored();
  assert.deepEqual(alone.map((r) => [r.name, r.law, r.c]), [['Loud', '16 U.S.C. 1280(a)(iii)', true], ['Own Law Creek', 'Law 9', true], ['Swapped River', '16 U.S.C. 1280(a)(iii)', true]]);
  // 999 m by 805 m, and a half circle of 402 m at each end.
  assert.ok(Math.abs(alone[0].ha - 131) <= 2, 'strip of ' + alone[0].ha + ' ha');
  // The Forest Service calls one stretch recreational: that one opens, and the other stays.
  assert.match((await syncRivers('usfs_rivers')(db, forest('Recreational'))).message, /^Less closed than in the last sync, so some ground opened: Swapped River\.$/);
  const both = await stored();
  assert.deepEqual(both.map((r) => [r.name, r.s]), [['Deep, Oregon', 'usfs_rivers'], ['Loud', 'blm_rivers'], ['Own Law Creek', 'blm_rivers'], ['Swapped River', 'blm_rivers']]);
  assert.ok(Math.abs(both[3].ha - alone[2].ha / 2) <= 1);
  assert.equal(both[1].ha, alone[0].ha, 'the river it meets is not cut');
  assert.equal((await syncRivers('blm_rivers')(db, lines(given))).message, null, 'the same rivers again: nothing to report');
  assert.deepEqual(await stored(), both);
  // A stretch that is no longer wild opens, and is reported.
  const changed = await syncRivers('blm_rivers')(db, lines([['Loud Wild and Scenic River', 'Scenic', line(-117)], ...given.slice(1)]));
  assert.match(changed.message, /some ground opened: Loud\./);
  await syncRivers('blm_rivers')(db, lines(given));
  const more = await syncRivers('blm_rivers')(db, lines([...given, ['Fresh Creek', 'Scenic', line(-116.3)]]));
  assert.equal(more.message, 'New, and open where not wild until its law is read: Fresh Creek.');
  await db.query('DELETE FROM meta.sync_run'); // or one river fewer of so few would stop the next one
  await syncRivers('blm_rivers')(db, lines(given));
  // Neither a class nobody knows nor a listed river that vanished changes anything.
  await assert.rejects(syncRivers('blm_rivers')(db, lines([...given, ['Odd Creek', 'Eligible', line(-116.4)]])), /class of Odd Creek is not known/);
  await assert.rejects(syncRivers('blm_rivers')(db, lines([...given.slice(0, 2), ...given.slice(3), ['New Creek', 'Wild', line(-116.4)]])), /no longer has Own Law Creek/);
  await assert.rejects(syncRivers('blm_rivers')(db, lines([...given.slice(1), ['Loud Wild and Scenic River', 'Wild', { type: 'LineString', coordinates: [] }]])), /have no shape/);
  assert.deepEqual(await stored(), both);
});

test('Las Vegas: the one area closes, and another boundary changes nothing', async () => {
  const valley = (w) => source({ '/1': [{ geometry: box(-115.3, 36, w, 0.36) }] });
  await syncDesignation('las_vegas_disposal')(db, valley(0.367));
  const stored = () => rows('SELECT DISTINCT name, kind, closes_land AS c, law FROM land.designation');
  const expected = [{ name: 'Las Vegas Valley disposal area', kind: 'other', c: true, law: 'Public Law 105-263, section 4(c): federal land only' }];
  assert.deepEqual(await stored(), expected);
  const again = await syncDesignation('las_vegas_disposal')(db, valley(0.367));
  assert.deepEqual([again.status, again.message], ['ok', null]);
  await assert.rejects(syncDesignation('las_vegas_disposal')(db, valley(0.45)), /not what its law describes/);
  assert.deepEqual(await stored(), expected);
});

test('every source that closes land comes before the scores, and they ask for it', () => {
  const closing = Object.entries(DESIGNATIONS).filter(([, d]) => d.closes).map(([code]) => code);
  assert.ok(closing.includes('las_vegas_disposal'));
  for (const code of closing) {
    assert.ok(LAND_INPUTS.includes(code), code + ' is asked for');
    assert.ok(CLOSURES.some((step) => STEPS[step].source === code), code + ' has a step before the scores');
  }
});

test('land the Forest Service acquired is a warning, never a closure', async () => {
  const from = source({ '/0': [{ NFSLANDUNITNAME: 'Pawnee National Grassland', geometry: box(-104, 40) }, { NFSLANDUNITNAME: null, geometry: box(-105, 40) }] });
  await syncDesignation('usfs_acquired')(db, from);
  assert.match(from.asked[0], /STATUS = 'Acquired'/);
  assert.equal((await syncDesignation('usfs_acquired')(db, from)).message, null, 'the same land is not reported as gone');
  assert.deepEqual(await rows('SELECT name, kind, closes_land AS c, left(plat_note, 42) AS why FROM land.designation ORDER BY 1'), ['National Forest', 'Pawnee National Grassland'].map((n) => (
    { name: n + ', acquired land', kind: 'acquired_land', c: false, why: 'The Forest Service lists this land as acqu' })));
});

test('overlapping parts of one area do not leave a hole', async () => {
  const square = (x, y, w) => box(x, y, w).coordinates;
  await syncWild([{ NLCS_NAME: 'A', geometry: { type: 'MultiPolygon', coordinates: [square(-117, 39, 0.4), square(-116.9, 39.1, 0.1)] } }]);
  const [r] = await rows('SELECT round(sum(ST_Area(geom))::numeric, 6)::text AS area FROM land.designation');
  assert.equal(r.area, '0.160000');
});

test('monuments and conservation areas are told apart by name when the code is no help', async () => {
  const r = await syncDesignation('blm_monuments_nca')(db, source({ '/0': [
    { NCA_NAME: 'Bears Ears', sma_code: null, geometry: box(-117, 39) },
    { NCA_NAME: "Baaj Nwaavjo I'tah Kukveni - Ancestral Footprints of the Grand Canyon", sma_code: null, geometry: box(-116, 39) },
    { NCA_NAME: 'Red Cliffs', sma_code: 'BLM_NM', geometry: box(-115, 39) },
    { NCA_NAME: 'Mystery', sma_code: null, geometry: box(-114, 39) },
  ] }));
  assert.deepEqual((await rows('SELECT kind FROM land.designation ORDER BY name')).map((x) => x.kind),
    ['national_monument', 'national_monument', 'other', 'conservation_area']);
  assert.match(r.message, /not recognised, still closed: Mystery\./);
});

test('a covered state with no records stops the grid and surface syncs', async () => {
  await statesAre('NV,UT');
  await assert.rejects(syncGrid(db, source({ '/1': townships, '/2': [section()] })), /no grid for UT/);
  await assert.rejects(syncSurface(db, source({ '/1': [{ ADMIN_ST: 'NV', ADMIN_AGENCY_CODE: 'BLM', geometry: box(-117, 39) }] })), /nothing for UT/);
});

test('a hole on the edge of an area stays a hole', async () => {
  const [outer] = box(-117, 39, 0.4).coordinates;
  const [hole] = box(-117, 39.1, 0.1).coordinates;
  const geometry = { type: 'Polygon', coordinates: [outer, hole] };
  await syncSurface(db, source({ '/1': [{ ADMIN_ST: 'NV', ADMIN_AGENCY_CODE: 'BLM', geometry }] }));
  await syncWild([{ NLCS_NAME: 'A', geometry }]);
  for (const table of ['surface', 'designation']) {
    const [r] = await rows(`SELECT round(sum(ST_Area(geom))::numeric, 6)::text AS area FROM land.${table}`);
    assert.equal(r.area, '0.150000', table);
  }
});

test('a failed sync is marked as recorded on its source', async () => {
  await assert.rejects(syncWild([]), (err) => err.recorded === true);
});

test('a land sync does not make a reader wait, and the reader keeps the old rows until it is saved', async () => {
  const blm = (n) => Array.from({ length: n }, (_, i) => ({ ADMIN_ST: 'NV', ADMIN_AGENCY_CODE: 'BLM', geometry: box(-117 + i * 0.1, 39) }));
  await syncSurface(db, source({ '/1': blm(2) }));
  await syncGrid(db, source({ '/1': townships, '/2': [section()] }));

  // A reader in the middle of its own work, as the map is while it draws.
  // Emptying the tables with TRUNCATE would wait for it, and it for the sync.
  const reader = await connect({ database: scratch.name });
  try {
    await reader.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    const seen = async () => (await reader.query(
      'SELECT (SELECT count(*)::int FROM land.surface) AS surface, (SELECT count(*)::int FROM land.section) AS sections'
    )).rows[0];
    assert.deepEqual(await seen(), { surface: 2, sections: 1 });
    await syncSurface(db, source({ '/1': blm(3) }));
    await syncGrid(db, source({ '/1': townships, '/2': [section(), section({ FRSTDIVID: 'NV1SN020', FRSTDIVLAB: '2' })] }));
    assert.deepEqual(await seen(), { surface: 2, sections: 1 });
    await reader.query('COMMIT');
    assert.deepEqual(await seen(), { surface: 3, sections: 2 });
  } finally {
    await reader.end();
  }
});
