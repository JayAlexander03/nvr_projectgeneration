// The Rules page: settings laid over the land, their order, preview, history, undo and own areas. Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { liftRules, underRules, applyPending } = require('../src/land-rules');
const { syncLandRules } = require('../src/sync/land-rules');
const { syncTargets } = require('../src/sync/targets');
const { STEPS } = require('../src/sync/steps');
const { stepsDue } = require('../src/weekly-start');
const { LOCK_KEY } = require('../src/sync/run');
const { readFile, layerAddress, readAddress } = require('../src/area-source');
const { readPlace } = require('../src/explorer');
const { createScratchDatabase } = require('./helpers/scratch-database');
const { zipOf } = require('./helpers/zip');

let scratch;
let db;
let pool;
let server;
let base;
const started = [];
const sync = { running: false, start: (steps) => { started.push(steps); return true; } };
const arcgis = {};
const box = (x, y, w, h = w) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + w}, ${y + h}, 4326))`;
const rows = async (sql, args) => (await db.query(sql, args)).rows;
const near = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 0.1, (message ?? '') + ' ' + actual + ' is not ' + expected);

async function send(path, method = 'GET', body) {
  const raw = Buffer.isBuffer(body);
  const reply = await fetch(base + path, {
    method, headers: { 'x-nvr-app': '1', ...(raw ? { 'content-type': 'application/octet-stream' } : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
  });
  return { status: reply.status, data: await reply.json() };
}
const change = (layer, category, setting, more = {}) => ({ layer, category, setting, ...more });
const apply = async (...changes) => { const r = await send('/api/rules', 'POST', { changes }); assert.equal(r.status, 202, JSON.stringify(r.data)); return r.data; };
const work = () => syncLandRules(db);
// Percent of a section that is likely open to metals, as it is ranked.
const open = async (id) => Number((await rows('SELECT coalesce(100 * (SELECT sum(acres) FROM app.section_open WHERE section_id = s.section_id) / (ST_Area(s.geom::geography) / 4046.8564224), 0) AS m FROM land.section s WHERE section_id = $1', [id]))[0].m);

test.before(async () => {
  scratch = await createScratchDatabase('landrules');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync, mapArcgis: arcgis }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  await pool?.end();
  await db?.end();
  await scratch.drop();
});

// Seven sections of Nevada, N1 to N7, and one of Utah, all in a row: N1 plain, N2 the ACEC Alpha, N3 a wilderness, N4 Reclamation land,
// N5 half under a withdrawal, N6 the ACEC Gamma, N7 land bought back; U1 the ACEC Beta.
test.beforeEach(async () => {
  started.length = 0;
  sync.running = false;
  await db.query(`TRUNCATE land.state, land.township, land.section, land.surface, land.designation, land.withdrawal, app.section_open, app.section_link, app.section_target, app.section_close, app.open_manager, app.cell_minerals, app.section_evidence, geo.mrds,
                  app.land_rule, app.land_rule_batch, app.land_rule_change, app.land_area, app.land_rule_size, meta.sync_run CASCADE`);
  await db.query("UPDATE app.land_rule_state SET revision = 0, applied = 0, land_states = '{}', mineral_states = '{}'");
  await db.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)}), ('UT', 'Utah', ${box(-114, 37, 5, 5)})`);
  await db.query(`INSERT INTO land.township VALUES ('TN', 'NV', '1N 1E', ${box(-117, 39, 0.1)}), ('TU', 'UT', '1N 1E', ${box(-113, 39, 0.1)})`);
  for (let i = 1; i <= 7; i += 1) await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('N${i}', 'TN', 'NV', '${i}', ${box(-117 + (i - 1) / 100, 39, 0.01)})`);
  await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, geom) VALUES ('U1', 'TU', 'UT', '1', ${box(-113, 39, 0.01)})`);
  const at = (i) => box(-117 + (i - 1) / 100, 39, 0.01);
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES ('BLM', 'NV', 'open', ${box(-117, 39, 0.03, 0.01)}), ('USBR', 'NV', 'excluded', ${at(4)}),
    ('BLM', 'NV', 'open', ${box(-116.96, 39, 0.03, 0.01)}), ('BLM', 'UT', 'open', ${box(-113, 39, 0.01)}), ('PVT', 'NV', 'private', ${box(-117, 39.01, 0.01)}), ('NPS', 'NV', 'excluded', ${box(-116.99, 39.01, 0.01)})`);
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, plat_note, law, geom) VALUES
    ('acec', 'Alpha', 'BLM', 'blm_acec', true, NULL, NULL, ${at(2)}), ('acec', 'Gamma', 'BLM', 'blm_acec', true, NULL, NULL, ${at(6)}), ('acec', 'Beta', 'BLM', 'blm_acec', true, NULL, NULL, ${box(-113, 39, 0.01)}),
    ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, NULL, NULL, ${at(3)}),
    ('acquired_land', 'Bought', 'USFS', 'usfs_acquired', false, 'Bought back.', NULL, ${at(7)}),
    ('other', 'Read Area', 'USFS', 'usfs_designated', true, NULL, 'A law', ${box(-117, 39, 0.001)})`);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, case_name, product_code, disposition, geo_state, first_seen, last_seen, geom) VALUES
    ('BLM', 'W1', 'Dam site', '231201', 'Authorized', 'NV', now(), now(), ${box(-116.96, 39, 0.005, 0.01)}),
    ('BLM', 'W2', 'Asked for', '231201', 'Pending', 'UT', now(), now(), ${box(-113, 39, 0.001, 0.01)}),
    ('BLM', 'CACA105843824', 'El Mirage', '231201', 'Authorized', 'NV', now(), now(), ${box(-117, 39.009, 0.001)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await db.query(`INSERT INTO geo.mrds (dep_id, site_name, dev_status, geom) SELECT section_id, section_id, 'Producer', ST_Centroid(geom) FROM land.section`);
  await db.query("INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance) SELECT section_id, 1, 'Gold', 'AU', 'Primary' FROM land.section");
  for (const source of new Set([...STEPS.targets.after.filter((s) => s !== 'rules').map((s) => STEPS[s].source)])) await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
  await syncTargets(db);
});

const snapshot = async () => JSON.stringify([
  await rows('SELECT id, agency_code, land_class, ST_AsText(geom) AS g, was, geom_full, rule_id FROM land.surface ORDER BY id'),
  await rows('SELECT id, kind, name, closes_land, plat_note, ST_AsText(geom) AS g, was, geom_full, rule_id FROM land.designation ORDER BY id'),
  await rows('SELECT id, case_number, effect, effect_basis, plat_note, plat_effect, ST_AsText(geom) AS g, was, geom_full, rule_id FROM land.withdrawal ORDER BY id')]);

test('National, then State, then Special: the narrower setting decides, and only the states touched are worked out again', async () => {
  for (const [id, m] of [['N1', 98], ['N2', 0], ['N4', 0], ['N5', 50], ['N6', 0], ['U1', 0]]) near(await open(id), m, id);
  const { states } = await apply(change('designation', 'acec', 'open'));
  assert.deepEqual(states, ['NV', 'UT']);
  assert.deepEqual(started, [['rules', 'candidates']]);
  await work();
  near(await open('N2'), 100); near(await open('N6'), 100); near(await open('U1'), 90);

  assert.deepEqual((await apply(change('designation', 'acec', 'closed', { state: 'NV' }))).states, ['NV']);
  const before = (await rows("SELECT xmin::text AS x FROM app.section_open WHERE section_id = 'U1'"))[0].x;
  await work();
  near(await open('N2'), 0); near(await open('N6'), 0); near(await open('U1'), 90);
  assert.equal((await rows("SELECT xmin::text AS x FROM app.section_open WHERE section_id = 'U1'"))[0].x, before, 'Utah was not worked out again');

  await apply(change('designation', 'acec', 'open', { item: 'Gamma' }));
  await work();
  near(await open('N2'), 0); near(await open('N6'), 100); near(await open('U1'), 90);
});

test('taking the settings off gives back exactly what the sources say, and a sync in between keeps them', async () => {
  const raw = await snapshot();
  const { data: area } = await send('/api/rules/areas/file?name=Mine&file=a.geojson&level=special', 'POST', square(-116.995, 39, 0.03, 0.01));
  await apply(change('designation', 'acec', 'open'), change('surface', 'USBR', 'conditional'), change('withdrawal', 'BLM:231201', 'metals'), change('surface', 'PVT', 'closed'),
    change('withdrawal', 'BLM:231201', 'open', { item: 'W1', whole: true }), change('area', String(area.id), 'conditional'));
  await applyPending(db);
  assert.notEqual(await snapshot(), raw);
  const laid = async () => rows("SELECT kind, name, closes_land, plat_note, round(ST_Area(geom)::numeric, 8) AS a FROM land.designation ORDER BY 1, 2, 5");
  const first = await laid();
  // A sync of one layer: it meets the source's own values and leaves the settings in force.
  await underRules(db, async () => {
    assert.equal((await rows("SELECT count(*)::int AS n FROM land.designation WHERE was IS NOT NULL OR made_by_rule OR NOT closes_land AND kind = 'acec'"))[0].n, 0);
    const kept = await rows("SELECT name, geom FROM land.designation WHERE kind = 'acec'");
    await db.query("DELETE FROM land.designation WHERE kind = 'acec'");
    for (const k of kept) await db.query("INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('acec', $1, 'BLM', 'blm_acec', true, $2)", [k.name, k.geom]);
    await db.query('SELECT land.apply_withdrawal_rules()');
  });
  assert.deepEqual(await laid(), first);
  await db.query("UPDATE land.designation SET id = id + 100000 WHERE false");
  await liftRules(db);
  const plain = (text) => text.replace(/"id":"\d+",/g, '');
  const sorted = (text) => JSON.parse(plain(text)).map((l) => l.map((r) => JSON.stringify(r)).sort());
  assert.deepEqual(sorted(await snapshot()), sorted(raw));
});

test('a National or State setting leaves alone what was read by name; only a Special one replaces it', async () => {
  await apply(change('designation', 'other', 'conditional'), change('withdrawal', 'BLM:231201', 'open'), change('withdrawal', 'BLM:231201', 'open', { state: 'NV' }));
  await applyPending(db);
  assert.equal((await rows("SELECT closes_land FROM land.designation WHERE name = 'Read Area'"))[0].closes_land, true);
  const effects = async () => Object.fromEntries((await rows('SELECT case_number, effect FROM land.withdrawal')).map((w) => [w.case_number, w.effect]));
  // The type was opened; an application still pending goes by its own setting.
  assert.deepEqual(await effects(), { W1: 'open', W2: 'closes', CACA105843824: 'closes' });
  await apply(change('withdrawal', 'BLM:231201', 'conditional', { item: 'CACA105843824' }), change('withdrawal', 'BLM:*Pending', 'open'));
  await applyPending(db);
  assert.deepEqual(await effects(), { W1: 'open', W2: 'open', CACA105843824: 'open' });
  const refused = await send('/api/rules', 'POST', { changes: [change('designation', 'other', 'open', { item: 'Read Area' })] });
  assert.equal(refused.status, 400);
  assert.match(refused.data.error, /at most Conditional/);
  await apply(change('designation', 'other', 'conditional', { item: 'Read Area' }));
});

const square = (x, y, w, h = w) => Buffer.from(JSON.stringify({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]] } }));
const addArea = async (name, shape, about = 'level=special') => {
  const r = await send('/api/rules/areas/file?name=' + name + '&file=a.geojson&' + about, 'POST', shape);
  assert.equal(r.status, 201, JSON.stringify(r.data));
  return String(r.data.id);
};

test('an own area decides the ground inside it, but opens nothing a law closes for good', async () => {
  // The east half of N1 to the west half of N5.
  const id = await addArea('Mine', square(-116.995, 39, 0.04, 0.01));
  assert.equal(started.length, 0);
  near(await open('N2'), 0);
  await apply(change('area', id, 'closed'));
  await work();
  near(await open('N1'), 48); near(await open('N5'), 50);
  await apply(change('area', id, 'open'));
  await work();
  near(await open('N1'), 98);
  near(await open('N2'), 100, 'the ACEC gives way');
  near(await open('N3'), 0, 'the wilderness does not');
  near(await open('N4'), 100, 'Reclamation land');
  near(await open('N5'), 100, 'the withdrawal gives way');
  near(await open('N6'), 0);
  // Reclamation land is at most conditional, so the warning stays.
  assert.equal((await rows("SELECT count(*)::int AS n FROM land.designation WHERE kind = 'manager_doubt' AND NOT closes_land AND plat_note IS NOT NULL"))[0].n, 1);
  // A Special setting on one ACEC outranks an area of a State, and a State area outranks a National setting.
  await db.query("UPDATE app.land_area SET level = 'state', state = 'NV'");
  await apply(change('designation', 'acec', 'closed', { item: 'Alpha' }), change('withdrawal', 'BLM:231201', 'closed'));
  await work();
  near(await open('N2'), 0); near(await open('N5'), 100);
});

test('a Special setting can decide the ground of its area whole', async () => {
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, geo_state, first_seen, last_seen, geom) VALUES ('BLM', 'W7', '231201', 'Authorized', 'NV', now(), now(), ${box(-116.99, 39, 0.01)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  await apply(change('designation', 'acec', 'open', { item: 'Alpha' }));
  await work();
  near(await open('N2'), 0, 'the withdrawal still closes it');
  await apply(change('designation', 'acec', 'open', { item: 'Alpha', whole: true }));
  await work();
  near(await open('N2'), 100);
});

test('the warning on land of another manager, and on what a law closes, is never lost', async () => {
  const doubts = async () => (await rows("SELECT kind, name FROM land.designation WHERE made_by_rule AND kind <> 'own_area' AND plat_note IS NOT NULL AND NOT ST_IsEmpty(geom) ORDER BY 1, 2")).map((d) => d.kind + ' ' + d.name);
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('other', 'Headwaters', 'BLM', 'blm_monuments_nca', true, ${box(-116.96, 39, 0.001)})`);
  const state = await addArea('Wide', square(-117, 39, 0.05, 0.01), 'level=state&state=NV');
  const special = await addArea('Mine', square(-117, 39, 0.05, 0.01));
  await apply(change('surface', 'USBR', 'conditional'), change('designation', 'other', 'conditional'), change('area', state, 'open'), change('area', special, 'open'));
  await applyPending(db);
  assert.match((await doubts()).join(), /manager_doubt Bureau of Reclamation/);
  assert.match((await doubts()).join(), /other El Mirage \(CACA105843824\)/);
  assert.match((await doubts()).join(), /other Headwaters/);
  assert.match((await doubts()).join(), /other Read Area/);
  const n4 = await readPlace(pool, -116.965, 39.005);
  assert.ok(n4.platChecks.length > 0);
  // What a law closes is at most conditional, also when its reading changed after it was opened.
  assert.equal((await send('/api/rules', 'POST', { changes: [change('withdrawal', 'BLM:231201', 'open', { item: 'CACA105843824' })] })).status, 400);
  await db.query("UPDATE land.designation SET closes_land = false WHERE name = 'Read Area'");
  await apply(change('designation', 'other', 'closed', { item: 'Read Area' }));
  await underRules(db, async () => { await db.query("UPDATE land.designation SET closes_land = true, plat_note = NULL WHERE name = 'Read Area'"); await db.query("UPDATE app.land_rule SET setting = 'open' WHERE item = 'Read Area'"); });
  assert.deepEqual(await rows("SELECT DISTINCT closes_land, plat_note IS NOT NULL AS warned FROM land.designation WHERE name = 'Read Area' AND NOT made_by_rule"), [{ closes_land: false, warned: true }]);
});

test('withdrawals: parks are locked, a case keeps its setting when its type changes, and one that spares metals is no doubt for them', async () => {
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, geo_state, first_seen, last_seen, geom) VALUES
    ('BLM', 'P1', '231501', 'Authorized', NULL, 'NV', now(), now(), ${box(-117, 39, 0.01)}), ('BLM', 'M1', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', 'NV', now(), now(), ${box(-117, 39, 0.01)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  for (const more of [{}, { item: 'P1' }]) assert.equal((await send('/api/rules', 'POST', { changes: [change('withdrawal', 'BLM:231501', 'open', more)] })).status, 400);
  const id = await addArea('Mine', square(-117, 39, 0.01));
  await apply(change('area', id, 'open'), change('withdrawal', 'BLM:*Pending', 'open', { item: 'W2' }), change('withdrawal', 'BLM:231104', 'conditional'));
  await work();
  near(await open('N1'), 0, 'the park');
  assert.equal((await rows("SELECT plat_effect FROM land.withdrawal WHERE case_number = 'M1'"))[0].plat_effect, 'closes_nonmetallic');
  await underRules(db, async () => { await db.query("UPDATE land.withdrawal SET disposition = 'Authorized' WHERE case_number = 'W2'"); await db.query('SELECT land.apply_withdrawal_rules()'); });
  assert.equal((await rows("SELECT effect FROM land.withdrawal WHERE case_number = 'W2'"))[0].effect, 'open');
});

test('odd requests are refused in words', async () => {
  for (const [path, method, body, status] of [['/api/rules/undo/x', 'POST', undefined, 404], ['/api/rules/areas/x', 'DELETE', undefined, 404], ['/api/rules/areas/x/read', 'POST', undefined, 404],
    ['/api/rules', 'POST', { changes: [change('area', '99', null)] }, 404], ['/api/rules', 'POST', { changes: [change('withdrawal', 'nonsense', null)] }, 400], ['/api/rules', 'POST', {}, 400]]) {
    const r = await send(path, method, body);
    assert.equal(r.status, status, path + ' ' + JSON.stringify(r.data));
  }
  const id = await addArea('Mine', square(-117, 39, 0.01));
  await send('/api/rules/areas/' + id, 'DELETE');
  assert.equal((await send('/api/rules', 'POST', { changes: [change('area', id, null)] })).status, 404);
  assert.throws(() => readFile('a.kml', Buffer.from('<Polygon>'.repeat(200000))), { status: 400 });
  assert.throws(() => readFile('a.zip', zipOf({ 'a.shp': 'x', 'b.shp': 'y' })), /2 shapefiles/);
});

test('conditional: open with a warning; private land stays possible only', async () => {
  await apply(change('designation', 'acec', 'conditional', { item: 'Alpha', reason: 'Ask the field office.' }), change('surface', 'USBR', 'conditional'), change('withdrawal', 'BLM:231201', 'conditional'), change('designation', 'acquired_land', 'closed'));
  await work();
  for (const id of ['N2', 'N4', 'N5']) near(await open(id), 100, id);
  near(await open('N7'), 0);
  const [n2, n4, n5] = await Promise.all([-116.985, -116.965, -116.9585].map((x) => readPlace(pool, x, 39.005)));
  assert.match(JSON.stringify(n2.platChecks), /Ask the field office/);
  assert.match(JSON.stringify(n4.platChecks), /Bureau of Reclamation/);
  assert.equal(n5.platChecks[0].case_number, 'W1');
  for (const [layer, category, setting, why] of [['surface', 'PVT', 'open', /never as likely open/], ['surface', 'USBR', 'open', /at most open with a warning/], ['designation', 'wilderness', 'conditional', /Wilderness Act/],
    ['surface', 'NPS', 'conditional', /National parks/], ['surface', 'BLM', 'metals', /Only a withdrawal/]]) {
    const r = await send('/api/rules', 'POST', { changes: [change(layer, category, setting)] });
    assert.equal(r.status, 400);
    assert.match(r.data.error, why);
  }
});

test('a preview says what a change would do and changes nothing', async () => {
  const raw = await snapshot();
  const { status, data } = await send('/api/rules/preview', 'POST', { changes: [change('designation', 'acec', 'open'), change('withdrawal', 'BLM:231201', 'closed', { item: 'W1' })] });
  assert.equal(status, 200, JSON.stringify(data));
  assert.equal(data.exact, true);
  const acres = Number((await rows("SELECT ST_Area(geom::geography) / 4046.8564224 AS a FROM land.section WHERE section_id = 'N2'"))[0].a);
  assert.ok(Math.abs(data.acres.metal.gained - 2.9 * acres) < 2, data.acres.metal.gained + ' of ' + acres);
  assert.equal(data.acres.metal.lost, 0);
  assert.deepEqual(data.ground.find((g) => g.code === 'au'), { code: 'au', name: 'Gold', gained: 3, lost: 0 });
  assert.equal(await snapshot(), raw);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.land_rule'))[0].n, 0);
  assert.equal(started.length, 0);
  // And it is what happens.
  await apply(change('designation', 'acec', 'open'));
  const total = async () => Number((await rows('SELECT sum(acres) AS m FROM app.section_open'))[0].m);
  const was = await total();
  await work();
  assert.ok(Math.abs(await total() - was - data.acres.metal.gained) < 2, 'as foretold');
});

test('a preview counts ground beside claims as it is ranked: what the claims leave', async () => {
  // BLM names only the section for it: it uses its own acres of the ACEC Alpha and leaves the rest.
  await db.query("INSERT INTO claims.claim (serial_number, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, acres) VALUES ('NV1', 'lode', 'Active', true, 'NV', now(), now(), now(), 20.66)");
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, basis, reading, geom) VALUES ('NV1', 'N2', 'listed_section', 'as_written', ${box(-116.99, 39, 0.01)})`);
  const preview = () => send('/api/rules/preview', 'POST', { changes: [change('designation', 'acec', 'open', { item: 'Alpha' })] });
  try {
    await syncTargets(db);
    const acres = Number((await rows("SELECT ST_Area(geom::geography) / 4046.8564224 AS a FROM land.section WHERE section_id = 'N2'"))[0].a);
    const { data } = await preview();
    assert.ok(Math.abs(data.acres.metal.gained - (acres - 20.66)) < 2, data.acres.metal.gained + ' of ' + acres);
    assert.equal(data.ground.find((g) => g.code === 'au').gained, 1);
    // Before the first ranking everything would seem gained.
    await db.query("DELETE FROM meta.sync_run WHERE source_code = 'cell_targets'");
    const early = await preview();
    assert.equal(early.status, 409);
    assert.match(early.data.error, /not ranked yet/);
  } finally {
    await db.query('TRUNCATE claims.claim, claims.claim_placement CASCADE');
  }
});

test('ranking all the ground takes a saved setting along, when the step for it was cut off', async () => {
  await apply(change('designation', 'acec', 'open', { item: 'Alpha' }));
  await syncTargets(db);
  near(await open('N2'), 100);
  assert.deepEqual((await rows('SELECT revision, applied, land_states FROM app.land_rule_state'))[0], { revision: 1, applied: 1, land_states: [] });
});

test('history and undo: in order, and an area taken off comes back', async () => {
  const raw = await snapshot();
  const id = await addArea('Mine', square(-116.99, 39, 0.01));
  const one = await apply(change('area', id, 'open'));
  const two = await apply(change('area', id, 'closed'));
  const early = await send('/api/rules/undo/' + one.batch, 'POST');
  assert.equal(early.status, 409);
  assert.match(early.data.error, /Mine was changed again/);
  assert.equal((await send('/api/rules/areas/' + id, 'DELETE')).status, 202);
  let { data } = await send('/api/rules');
  assert.equal(data.areas.length, 0);
  assert.equal(data.rules.length, 0);
  assert.equal((await send('/api/rules/undo/' + data.history[0].id, 'POST')).status, 202);
  ({ data } = await send('/api/rules'));
  assert.equal(data.areas.length, 1);
  assert.equal(data.rules[0].setting, 'closed');
  assert.equal(data.history[1].undone, true);
  assert.equal((await send('/api/rules/undo/' + two.batch, 'POST')).status, 202);
  assert.equal((await send('/api/rules/undo/' + one.batch, 'POST')).status, 202);
  await applyPending(db);
  assert.equal(await snapshot(), raw);
  assert.equal((await send('/api/rules/undo/99999', 'POST')).status, 404);
});

test('nothing is saved during a sync, and what was saved but not worked out is due at once', async () => {
  sync.running = true;
  for (const path of ['/api/rules', '/api/rules/preview']) assert.equal((await send(path, 'POST', { changes: [change('designation', 'acec', 'open')] })).status, 409);
  sync.running = false;
  await db.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
  assert.equal((await send('/api/rules', 'POST', { changes: [change('designation', 'acec', 'open')] })).status, 409);
  await db.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]);
  for (const s of Object.values(STEPS)) await db.query("INSERT INTO meta.sync_run (source_code, status, started_at, finished_at) VALUES ($1, 'ok', now() - interval '2 hours', now())", [s.source]);
  await db.query("UPDATE meta.sync_run SET started_at = now() - interval '2 days' WHERE source_code = 'land_rules'");
  assert.deepEqual(await stepsDue(db), []);
  await db.query("UPDATE meta.sync_run SET started_at = now() - interval '2 hours' WHERE source_code = 'land_rules'");
  await apply(change('designation', 'acec', 'open'));
  assert.deepEqual(await stepsDue(db), ['rules', 'targets', 'candidates', 'alerts']);
  assert.equal((await send('/api/rules/preview', 'POST', { changes: [change('surface', 'BLM', 'closed')] })).status, 409);
  await work();
  assert.deepEqual((await rows('SELECT revision, applied, land_states, mineral_states FROM app.land_rule_state'))[0], { revision: 1, applied: 1, land_states: [], mineral_states: [] });
  assert.equal((await send('/api/rules', 'POST', { changes: [change('designation', 'acec', 'open')] })).status, 400);
});

test('the page lists every layer with its reading, and finds areas and cases by name', async () => {
  await apply(change('designation', 'acec', 'open', { state: 'NV' }));
  await work();
  const { data } = await send('/api/rules');
  const acec = data.categories.find((c) => c.category === 'acec');
  assert.equal(acec.reading, 'closed', 'the reading without the setting');
  assert.equal(acec.n, 3);
  assert.equal(data.categories.find((c) => c.category === 'wilderness').most, 'closed');
  assert.equal(data.categories.find((c) => c.category === 'BLM:231201').reading, 'closed');
  assert.equal(data.categories.find((c) => c.category === 'BLM:*Pending').n, 1);
  assert.equal(data.special.find((c) => c.item === 'Read Area').most, 'conditional');
  assert.equal(data.special.find((c) => c.item === 'CACA105843824').label, 'El Mirage');
  // What the owner decided before the page is told apart, also where the ground stays in doubt.
  assert.deepEqual([acec.decided, data.categories.find((c) => c.category === 'wilderness').decided], [true, false]);
  const mirage = async () => { const { special } = (await send('/api/rules')).data; const c = special.find((x) => x.item === 'CACA105843824'); return [c.basis, c.decided]; };
  const was = (await db.query("SELECT effect, reviewed, plat_note FROM land.withdrawal_case_rule WHERE case_number = 'CACA105843824'")).rows[0];
  const now = (reviewed, platNote, effect = 'open') => db.query("UPDATE land.withdrawal_case_rule SET reviewed = $1, plat_note = $2, effect = $3, plat_effect = CASE WHEN $2::text IS NULL THEN NULL ELSE 'closes' END WHERE case_number = 'CACA105843824'", [reviewed, platNote, effect]);
  await now(true, 'The plat may close it.');
  assert.deepEqual(await mirage(), ['doubt', true]);
  await now(false, 'The plat may close it.');
  assert.deepEqual(await mirage(), ['doubt', false]);
  await now(true, null);
  assert.deepEqual(await mirage(), ['yours', true]);
  await now(was.reviewed, was.plat_note, was.effect);
  assert.equal(data.rules[0].label, 'Areas of Critical Environmental Concern (ACEC), Nevada');
  assert.equal(data.undecided.length, 1);
  assert.deepEqual((await send('/api/rules/find?q=alph')).data.map((x) => x.item), ['Alpha']);
  assert.deepEqual((await send('/api/rules/find?q=dam%20s')).data.map((x) => x.item), ['W1']);
  assert.deepEqual((await send('/api/rules/find?q=%25%25%25')).data, []);
  // One name in two states: each alone, or both.
  await db.query("UPDATE land.designation SET name = 'Alpha' WHERE name = 'Beta'");
  assert.deepEqual((await send('/api/rules/find?q=alph')).data.map((x) => [x.state, x.label]), [['NV', 'Alpha, Nevada'], ['UT', 'Alpha, Utah'], ['', 'Alpha, in all 2 states']]);
  assert.deepEqual((await apply(change('designation', 'acec', 'closed', { state: 'UT', item: 'Alpha' }), change('designation', 'acec', 'open', { item: 'Alpha' }))).states, ['NV', 'UT']);
  await work();
  near(await open('N2'), 100); near(await open('U1'), 0);
});

test('own areas are read from GeoJSON, KML, a shapefile in any projection, and a public map address', async () => {
  const kml = '<kml xmlns:k="x"><k:Placemark><k:Polygon><k:outerBoundaryIs><k:LinearRing><k:coordinates>-116.9,39,0 -116.8,39,0 -116.8,39.1,0 -116.9,39.1,0 -116.9,39,0</k:coordinates></k:LinearRing></k:outerBoundaryIs><k:innerBoundaryIs><k:LinearRing><k:coordinates>-116.88,39.02 -116.82,39.02 -116.82,39.08 -116.88,39.08 -116.88,39.02</k:coordinates></k:LinearRing></k:innerBoundaryIs></k:Polygon></k:Placemark></kml>';
  assert.equal((await send('/api/rules/areas/file?name=K&file=a.kml', 'POST', Buffer.from(kml))).status, 201);
  near((await rows('SELECT ST_Area(geom) * 10000 AS a FROM app.land_area'))[0].a, 64);
  // One square kilometre near 117 west in UTM zone 11, in metres.
  const points = [[500000, 4400000], [500000, 4401000], [501000, 4401000], [501000, 4400000], [500000, 4400000]];
  const shape = Buffer.alloc(100 + 8 + 48 + 80);
  shape.writeInt32BE(9994, 0); shape.writeInt32LE(5, 32); shape.writeInt32BE(1, 100); shape.writeInt32BE(64, 104); shape.writeInt32LE(5, 108); shape.writeInt32LE(1, 144); shape.writeInt32LE(5, 148);
  points.forEach(([x, y], i) => { shape.writeDoubleLE(x, 156 + i * 16); shape.writeDoubleLE(y, 164 + i * 16); });
  const prj = 'PROJCS["NAD_1983_UTM_Zone_11N",GEOGCS["GCS_North_American_1983",DATUM["D_North_American_1983",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",-117.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]';
  const zipped = await send('/api/rules/areas/file?name=S&file=a.zip', 'POST', zipOf({ 'a.prj': prj, 'a.shp': shape }));
  assert.equal(zipped.status, 201, JSON.stringify(zipped.data));
  near(zipped.data.acres, 247.3);
  assert.deepEqual(zipped.data.states, ['NV']);
  const refused = async (name, bytes, why) => { const r = await send('/api/rules/areas/file?name=X&file=' + name, 'POST', bytes); assert.equal(r.status, 400, name); assert.match(r.data.error, why); };
  await refused('a.zip', zipOf({ 'a.shp': shape }), /\.prj/);
  await refused('a.zip', Buffer.from('no'), /not a zip/);
  await refused('a.txt', Buffer.from('no'), /Choose a GeoJSON/);
  await refused('a.json', Buffer.from('{'), /not valid GeoJSON/);
  await refused('a.json', Buffer.from('{"type":"Point","coordinates":[1,2]}'), /no areas/);
  await refused('a.json', square(500000, 4400000, 1000), /not in degrees|could not be read|No usable/);
  await refused('a.json', square(10, 10, 1), /outside the states/);
  assert.equal((await send('/api/rules/areas/file?name=&file=a.json', 'POST', square(-117, 39, 1))).status, 400);
  assert.equal((await send('/api/rules/areas/file?name=X&file=a.json&level=state&state=UT', 'POST', square(-117, 39, 1))).status, 400);

  for (const bad of ['http://gis.blm.gov/a/MapServer/1', 'https://localhost/a/MapServer/1', 'https://10.0.0.1/a/MapServer/1', 'https://a.b.gov:8443/x/MapServer/1', 'https://gis.blm.gov/a/MapServer', 'nonsense']) assert.throws(() => layerAddress(bad), { status: 400 });
  assert.equal(layerAddress('https://gis.blm.gov/a/MapServer/1/query?where=1'), 'https://gis.blm.gov/a/MapServer/1');
  let shift = 0;
  arcgis.count = async () => 1;
  arcgis.readLayer = async (url, { onPage }) => { await onPage([{ geometry: JSON.parse(square(-117 + shift, 39, 0.01)).geometry }]); return { vanished: [] }; };
  const added = await send('/api/rules/areas/address', 'POST', { name: 'From BLM', url: 'https://gis.blm.gov/a/MapServer/1', where: "X = 'Y'" });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.deepEqual(await rows("SELECT origin, layer_where FROM app.land_area WHERE name = 'From BLM'"), [{ origin: 'https://gis.blm.gov/a/MapServer/1', layer_where: "X = 'Y'" }]);
  await apply(change('area', String(added.data.id), 'closed'));
  await work();
  near(await open('N1'), 0);
  assert.equal((await send('/api/rules/areas/' + added.data.id + '/read', 'POST')).data.changed, false);
  shift = 0.01;
  assert.equal((await send('/api/rules/areas/' + added.data.id + '/read', 'POST')).data.changed, true);
  await work();
  near(await open('N1'), 98);
  arcgis.count = async () => 6000;
  await assert.rejects(readAddress(arcgis, 'https://gis.blm.gov/a/MapServer/1'), /6,000 shapes/);
  assert.ok(readFile('a.geojson', square(0, 0, 1)).shapes.length === 1);
});
