// 40-acre cells, candidates, their export and the check after a sync, against a
// scratch database. BLM's service is played by a stand-in; nothing leaves this PC.
// Needs the container: npm run db:up
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { connect, createPool } = require('../src/db');
const { createApp } = require('../src/app');
const { cutSection } = require('../src/cells');
const { LAND_INPUTS } = require('../src/sync/scores');
const { EDIT_LOCK } = require('../src/candidates');
const { syncCandidates } = require('../src/sync/candidates');
const { createScratchDatabase } = require('./helpers/scratch-database');

let scratch;
let db;
let pool;
let server;
let base;
const T = 'NV210260N0480E0';
const S1 = T + 'SN010';
const S2 = T + 'SN020';
const S3 = T + 'SN030';
// A section of about a mile each way, and a quarter of a mile of it.
const W = 0.0186;
const H = 0.0145;
const [w, h] = [W / 4, H / 4];
const box = (x, y, dx, dy) => `ST_Multi(ST_MakeEnvelope(${x}, ${y}, ${x + dx}, ${y + dy}, 4326))`;
const ring = (x, y, dx, dy) => ({ type: 'Polygon', coordinates: [[[x, y], [x + dx, y], [x + dx, y + dy], [x, y + dy], [x, y]]] });
const rows = async (sql, args) => (await db.query(sql, args)).rows;

// Column 0 to 3 from the west, row 0 to 3 from the south, of section 1.
const NAMES = [['SWSW', 'SESW', 'SWSE', 'SESE'], ['NWSW', 'NESW', 'NWSE', 'NESE'], ['SWNW', 'SENW', 'SWNE', 'SENE'], ['NWNW', 'NENW', 'NWNE', 'NENE']];
const cellId = (name) => S1 + 'A' + name;
const blm = { asked: [], fail: null, vanished: [], features: [] };
const arcgis = {
  findLayer: async (url, pattern) => { assert.match('PLSS Intersected', pattern); return url + '/3'; },
  readLayer: async (url, { where, onPage }) => {
    blm.asked.push(where);
    if (blm.fail) throw new Error(blm.fail);
    await new Promise((resolve) => setTimeout(resolve, 30));
    await onPage(blm.features);
    return { expected: blm.features.length, read: blm.features.length, vanished: blm.vanished, simplified: [] };
  },
};
const feature = (section, type, label, shape, more = {}) => ({
  type: 'Feature', geometry: shape,
  properties: { FRSTDIVID: section, SECDIVID: type ? section + type + label.replace(' ', '') : null, SECDIVTYP: type, SECDIVLAB: label, SECDIVNO: label, SECDIVSUF: null, ...more },
});

async function send(path, method = 'GET', body, headers = { 'x-nvr-app': '1' }) {
  const reply = await fetch(base + path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: reply.status, data: await reply.json() };
}
const open = (body = { lon: -116.99, lat: 39.01 }) => send('/api/cells', 'POST', body);
const save = (cells, over = {}) => send('/api/candidates', 'POST', { name: 'Pequop North', commodity: 'au', cells: cells.map((c) => (c.startsWith(T) ? c : cellId(c))), ...over });
// A placer claim of 40 acres, so that the shape of one cell is its true outline.
async function claim(serial, geom, { open: isOpen = true, type = 'placer', acres = 40 } = {}) {
  await db.query(
    `INSERT INTO claims.claim (serial_number, claim_name, claim_type, disposition, is_open, geo_state, blm_created, first_seen, last_seen, acres, geom)
     VALUES ($1, 'BAR ' || $1, $3, 'Active', $2, 'NV', now(), now(), now(), $4, ${geom ?? 'NULL'})`,
    [serial, isOpen, type, acres]
  );
}

test.before(async () => {
  scratch = await createScratchDatabase('candidates');
  db = await connect({ database: scratch.name });
  pool = createPool({ database: scratch.name });
  server = createApp({ db: pool, sync: { running: false, start: () => true }, arcgis }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
});
test.after(async () => {
  if (server) { server.closeAllConnections(); server.close(); }
  if (pool) await pool.end();
  if (db) await db.end();
  await scratch.drop();
});

// Section 1 has BLM cells: 15 aliquots and, in its NENE, a lot in two pieces. Section 2, to its east, has none
// (one untyped piece). Section 3, further east, has one aliquot and a mineral survey. BLM land throughout, but the
// west column of section 1 is private from the top down to half way. A wilderness closes the SESE of section 1 and
// 40 percent of the cell west of it. A withdrawal that spares metals covers NWNE. Claims of known outline lie on SENE
// and on the SW quarter.
test.beforeEach(async () => {
  Object.assign(blm, { asked: [], fail: null, vanished: [] });
  blm.features = NAMES.flatMap((row, r) => row.map((name, c) => [name, c, r])).filter(([name]) => name !== 'NENE')
    .map(([name, c, r]) => feature(S1, 'A', name, ring(-117 + c * w, 39 + r * h, w, h)));
  const top = [-117 + 3 * w, 39 + 3 * h];
  blm.features.push(
    feature(S1, 'L', 'L 1', ring(top[0], top[1], w / 2, h)), feature(S1, 'L', 'L 1', ring(top[0] + w / 2, top[1], w / 2, h)),
    feature(S2, null, null, ring(-117 + W, 39, W, H)),
    feature(S3, 'A', 'SWSW', ring(-117 + 2 * W, 39, w, h)), feature(S3, null, null, ring(-117 + 2 * W, 39 + h, W, 3 * h)),
    feature('NV999999N9999E9SN010', 'A', 'NENE', ring(-100, 39, w, h)),
  );
  await db.query(`TRUNCATE claims.claim, claims.closed_claim, claims.claim_owner, claims.claim_holder, claims.claimant, claims.company, claims.claim_placement, land.state, land.township,
                  land.section, land.surface, land.designation, land.withdrawal, land.mineral_estate, land.county, land.quarter_quarter, land.township_cells, app.candidate, app.alert, app.section_evidence, app.section_close, meta.sync_run CASCADE`);
  await db.query("UPDATE meta.setting SET value = 'NV' WHERE key = 'states'");
  await db.query(`INSERT INTO land.state VALUES ('NV', 'Nevada', ${box(-120, 35, 6, 7)})`);
  await db.query(`INSERT INTO land.township VALUES ('${T}', 'NV', '26N 48E', ${box(-117, 39, 3 * W, H)})`);
  for (const [i, id] of [S1, S2, S3].entries()) {
    await db.query(`INSERT INTO land.section (section_id, plss_id, state, label, division_type, is_surveyed, geom) VALUES ($1, $2, 'NV', $3, 'SN', $4, ${box(-117 + i * W, 39, W, H)})`,
      [id, T, '0' + (i + 1), i !== 1]);
  }
  await db.query(`INSERT INTO land.surface (agency_code, admin_state, land_class, geom) VALUES
    ('PVT', 'NV', 'private', ${box(-117, 39 + 2 * h, w, 2 * h)}), ('BLM', 'NV', 'open', ${box(-117, 39, w, 2 * h)}), ('BLM', 'NV', 'open', ${box(-117 + w, 39, 3 * W - w, H)})`);
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES
    ('wilderness', 'Quiet', 'BLM', 'blm_wilderness_wsa', true, ${box(-117 + 2.6 * w, 39, 1.4 * w, h)})`);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, first_seen, last_seen, geom) VALUES
    ('BLM', 'W2', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), ${box(-117 + 2 * w, 39 + 3 * h, w, h)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  for (const source of LAND_INPUTS) await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
  // Overlaps the cell west of it, SWNE, by a hair: about 0.05 of an acre.
  await claim('NV1', box(-117 + 3 * w - 0.000006, 39 + 2 * h, w, h));
  await claim('NV2', box(-117, 39, 2 * w, 2 * h), { acres: 160 });
  await claim('GONE', box(-117 + w, 39 + 2 * h, w, h), { open: false });
});

const scoreSections = async () => {
  for (const source of ['cell_targets', 'blm_claims_open']) await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ($1, 'ok', now())", [source]);
  // Near section 1 a producer and rock samples, near section 2 a known deposit and stream sediment.
  await db.query(`INSERT INTO app.section_evidence VALUES ('${S1}', 'au', 65), ('${S2}', 'au', ${1024 + 256})`);
  await db.query(`INSERT INTO app.section_close VALUES ('${S1}', 'free', 365, 2000, 3, 1), ('${S2}', 'free', 365, 900, 3, 1)`);
};

test('a township is copied from BLM once, and ground without cells is cut into approximate ones', async () => {
  const [first, again] = await Promise.all([open(), open()]); // at the same time: one copy
  assert.equal(first.status, 200);
  assert.equal(again.status, 200);
  assert.deepEqual(blm.asked, ["PLSSID = '" + T + "'"]);
  const [t] = first.data.townships;
  assert.deepEqual([t.plss, t.label, t.state, t.copied], [T, 'T26N R48E', 'NV', true]);
  const of = (section) => t.cells.filter((c) => c.section === section);
  assert.equal(of(S1).length, 16);
  assert.ok(of(S1).every((c) => !c.approximate && Math.abs(c.acres - 40) < 1), 'the lot in two pieces is one cell');
  assert.ok(of(S1).some((c) => c.label === 'Lot 1'));
  assert.equal(of(S2).length, 16);
  assert.ok(of(S2).every((c) => c.approximate && Math.abs(c.acres - 40) < 1));
  const nwnw = of(S2).find((c) => c.label === 'NWNW').shape.coordinates.flat(2);
  assert.ok(Math.min(...nwnw.map((p) => p[0])) < -117 + W + 1e-6 && Math.max(...nwnw.map((p) => p[1])) > 39 + H - 1e-6, 'NWNW is in the north-west corner');
  assert.equal(of(S3).length, 16, 'one BLM cell, and the survey cut into the 15 around it');
  assert.equal(of(S3).filter((c) => !c.approximate).length, 1);
  assert.ok(Math.abs(t.cells.reduce((sum, c) => sum + c.acres, 0) - (await rows('SELECT sum(ST_Area(geom::geography)) / 4046.8564224 AS a FROM land.section'))[0].a) < 0.5, 'no gap and no overlap');
  assert.equal((await open()).data.townships[0].copied, false);
  assert.equal(blm.asked.length, 1);
});

test('when BLM cannot be read, or sends only part, nothing is stored and the page is told', async () => {
  blm.fail = 'ENOTFOUND';
  const failed = await open();
  assert.equal(failed.status, 424);
  assert.match(failed.data.error, /could not be copied from BLM.*internet/);
  blm.fail = null;
  blm.vanished = [7];
  assert.equal((await open()).status, 424);
  assert.equal((await rows('SELECT count(*)::int AS n FROM land.quarter_quarter'))[0].n, 0);
  blm.vanished = [];
  assert.equal((await open()).status, 200);
  assert.equal((await open({ lon: -100, lat: 30 })).status, 404);
  for (const wrong of [{}, { lon: '1', lat: 2 }, { lon: 1, lat: 200 }]) assert.equal((await open(wrong)).status, 400);
  assert.equal((await send('/api/cells', 'POST', { lon: -116.99, lat: 39.01 }, {})).status, 403, 'only for the app itself');
});

test('each cell is free, partly closed, private, closed or claimed', async () => {
  const { cells } = (await open()).data.townships[0];
  const state = (name, key = 'metal') => cells.find((c) => c.id === cellId(name))[key];
  assert.equal(state('SENE'), 'claimed');
  assert.equal(state('SWNE'), 'free', 'a hairline overlap does not count');
  for (const name of ['SWSW', 'SESW', 'NWSW', 'NESW']) assert.equal(state(name), 'claimed', 'the outline covers them');
  assert.equal(state('SENW'), 'free', 'the claim there is closed');
  assert.equal(state('SESE'), 'closed');
  assert.equal(state('SWSE'), 'partly');
  assert.ok(Math.abs(cells.find((c) => c.id === cellId('SWSE')).availMetal - 0.6) < 0.01);
  assert.equal(state('NWNW'), 'private');
  assert.equal(cells.find((c) => c.id === cellId('NWNW')).availMetal, 0);
  assert.equal(state('NWNE'), 'free');
  assert.equal(state('NWNE', 'nonMetal'), 'closed');
  // Ground no surface manager is on record for counts as closed.
  await db.query("DELETE FROM land.surface WHERE agency_code = 'BLM'");
  assert.equal((await open()).data.townships[0].cells.find((c) => c.id === cellId('NENW')).metal, 'closed');
});

test('where only land patents tell, minerals are known on their ground alone, also on private land California leaves off its map', async () => {
  const cellsNow = async () => Object.fromEntries((await open()).data.townships[0].cells.filter((c) => c.section === S1).map((c) => [c.label, c]));
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('minerals_nv', 'ok', now()), ('minerals_ca', 'ok', now())");
  // The north-west cell is private; the one east of it is federal.
  await db.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES ('minerals_nv', 'NV', 'HOMESTEAD', 'hardrock', ${box(-117, 39, 2 * w, H)})`);
  let cells = await cellsNow();
  assert.deepEqual([cells.NWNW.metal, cells.NWNW.split > 0.99, cells.NWNW.unshown], ['split', true, null]);
  assert.deepEqual([cells.NWNE.split, cells.NWNE.unshown], [null, null], 'not known, never none');
  // A patent beside it that reaches over by a hair says nothing of the cell; one that is not certain is told apart.
  await db.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES ('minerals_nv', 'NV', 'SOLD', 'undetermined', ${box(-117 + 3 * w, 39, w, H)}), ('minerals_nv', 'NV', 'HOMESTEAD', 'hardrock', ${box(-117 + 3 * w - 0.000006, 39, 0.000006, H)})`);
  assert.equal((await cellsNow()).NWNE.split, null);
  const { id } = (await save(['NWNW', 'NWNE'], { name: 'By patent' })).data;
  const { land } = (await send('/api/candidates/' + id)).data;
  assert.deepEqual([land.mineralsByPatents, Math.round(100 * land.split), Math.round(100 * land.mineralsUnmapped), Math.round(100 * land.mineralsUnclear)], [true, 50, 50, 0]);
  const told = await fetch(base + '/api/candidates/' + id + '/export.geojson').then((r) => r.json());
  assert.deepEqual([told.features[0].properties.private_over_federal_minerals, told.features[0].properties.federal_land_minerals_not_shown], ['yes', 'not mapped']);
  await db.query("UPDATE land.township SET state = 'CA'");
  await db.query("UPDATE land.surface SET land_class = 'excluded', agency_code = 'UND', admin_state = 'NV' WHERE land_class = 'private'");
  cells = await cellsNow();
  assert.deepEqual([cells.NWNW.metal, cells.NWNW.split > 0.99, cells.NWNW.availMetal], ['split', true, 0]);
  await db.query('DELETE FROM land.mineral_estate');
  assert.equal((await cellsNow()).NWNW.metal, 'closed', 'without a patent nothing says it is private');
});

test('private land over federal minerals is a category of its own, and missing minerals are flagged', async () => {
  const cellsNow = async () => (await open()).data.townships[0].cells;
  const nwnw = (cells) => cells.find((c) => c.id === cellId('NWNW'));
  assert.deepEqual([nwnw(await cellsNow()).metal, nwnw(await cellsNow()).split, nwnw(await cellsNow()).unshown], ['private', null, null], 'Nevada is not mapped');
  await db.query("UPDATE land.township SET state = 'UT'");
  await db.query("INSERT INTO meta.sync_run (source_code, status, finished_at) VALUES ('minerals_ut', 'ok', now())");
  assert.equal(nwnw(await cellsNow()).metal, 'private', 'mapped, and none there');
  // Under the west column and the one next to it.
  await db.query(`INSERT INTO land.mineral_estate (source_code, state, code, class, geom) VALUES ('minerals_ut', 'UT', 'X', 'hardrock', ${box(-117, 39, 2 * w, H)})`);
  const c = nwnw(await cellsNow());
  assert.deepEqual([c.metal, c.availMetal, c.split > 0.99], ['split', 0, true], 'never counted as open');
  const { id } = (await save(['NWNW', 'NENW', 'NWNE'], { name: 'Split' })).data;
  const [listed] = (await send('/api/candidates')).data.candidates;
  assert.deepEqual([listed.hasPrivate, listed.hasSplit, listed.hasUnshown], [true, true, true]);
  assert.ok(Math.abs(listed.availability - 200 / 3) < 0.5, 'federal land without mapped minerals stays open');
  const { land } = (await send('/api/candidates/' + id)).data;
  assert.ok(land.mineralsUnmapped === 0 && Math.abs(land.split - 1 / 3) < 0.01 && Math.abs(land.unshown - 1 / 3) < 0.01);
  const told = await fetch(base + '/api/candidates/' + id + '/export.geojson').then((r) => r.json());
  assert.deepEqual([told.features[0].properties.private_over_federal_minerals, told.features[0].properties.federal_land_minerals_not_shown], ['yes', 'yes']);
  assert.equal((await fetch(base + '/api/candidates/' + id + '/export.zip')).status, 200);
  // One of its three cells in a state without a map: that part is told apart, not taken for none.
  await db.query("UPDATE land.quarter_quarter SET plss_id = 'AZ1' WHERE qq_id = $1", [cellId('NENW')]);
  assert.ok(Math.abs((await send('/api/candidates/' + id)).data.land.mineralsUnmapped - 1 / 3) < 0.01);
});

test('a candidate is saved, listed, read, changed and deleted', async () => {
  await scoreSections();
  const cells = (await open()).data.townships[0].cells;
  const east = cells.find((c) => c.section === S2 && c.label === 'NWNW').id;
  const made = await save(['SWNE', 'NENW', 'NWNW', east], { name: '  Pequop North ' });
  assert.equal(made.status, 201);
  const { id } = made.data;
  const [c] = (await send('/api/candidates')).data.candidates;
  assert.deepEqual([c.id, c.name, c.status, c.commodity, c.cells, c.claimed, c.closed, c.hasPrivate, c.inStudyArea], [id, 'Pequop North', 'Candidate', 'au', 4, 0, 0, true, false]);
  assert.ok(Math.abs(c.acres - 160) < 2);
  assert.deepEqual([c.evidence.rank, c.close, c.room, c.newClaims, c.partClaimed], [2, { metres: 900, rank: 3 }, 5, 0, false], 'the best of its sections, never their kinds added up; 120 open acres');
  assert.ok(Math.abs(c.availability - 75) < 0.3, 'private land is not open land: ' + c.availability);
  assert.deepEqual(c.places, [{ plss: T, township: 'T26N R48E', state: 'NV', sections: ['01', '02'] }]);

  const full = (await send('/api/candidates/' + id)).data;
  assert.equal(full.cellList.length, 4);
  assert.deepEqual(full.sections.map((x) => [x.label, x.evidence.rank, x.metres]), [['01', 2, 2000], ['02', 2, 900]], 'stream sediment beside a deposit counts');
  assert.deepEqual(full.surface.map((s) => s.agency), ['BLM', 'PVT']);
  assert.deepEqual(full.claimsOn, [], 'the hairline overlap is no claim on it');
  assert.deepEqual([full.neighbours.claims, full.neighbours.holders, full.neighbours.unknown], [2, 0, 2]);
  assert.equal((await send('/api/candidates/shapes')).data.features[0].geometry.type, 'MultiPolygon');
  assert.deepEqual((await send('/api/explorer/place?lon=-116.995&lat=39.001')).data.candidates, [{ id, name: 'Pequop North', status: 'Candidate', commodity: 'Gold' }]);

  assert.equal((await send('/api/candidates/' + id + '/comments', 'POST', { text: 'Worth a day <b>there</b>.' })).status, 201);
  assert.equal((await send('/api/candidates/' + id + '/comments', 'POST', { text: '  ' })).status, 400);
  assert.equal((await send('/api/candidates/' + id, 'PUT', { status: 'Reviewing', name: 'Pequop' })).status, 200);
  assert.equal((await send('/api/candidates/' + id, 'PUT', { cells: [cellId('SWNE')] })).status, 200);
  const later = (await send('/api/candidates/' + id)).data;
  assert.deepEqual([later.name, later.status, later.cells, later.commentList[0].body, later.availability > 99.8], ['Pequop', 'Reviewing', 1, 'Worth a day <b>there</b>.', true]);
  assert.deepEqual((await open({ candidate: id })).data.picked, [cellId('SWNE')]);

  assert.equal((await send('/api/candidates/' + id, 'PUT', { status: 'Staked' })).status, 400);
  assert.equal((await send('/api/candidates/' + id, 'DELETE')).status, 200);
  assert.equal((await send('/api/candidates/' + id)).status, 404);
  assert.equal((await send('/api/candidates/' + id, 'PUT', { name: 'x' })).status, 404);
  assert.equal((await send('/api/candidates/abc')).status, 404);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.candidate_comment'))[0].n, 0);
});

test('ground closed except to metals is open to rare earths as to gold, and to fluorite with the warning', async () => {
  const { cells } = (await open()).data.townships[0];
  const share = (name) => cells.find((c) => c.id === cellId(name)).metalsOnly;
  assert.ok(share('NWNE') > 0.99 && share('SWNE') === 0);
  const read = async (made) => {
    assert.equal(made.status, 201);
    const c = (await send('/api/candidates/' + made.data.id)).data;
    const p = (await fetch(base + '/api/candidates/' + made.data.id + '/export.geojson').then((r) => r.json())).features[0].properties;
    const kml = await fetch(base + '/api/candidates/' + made.data.id + '/export.kml').then((r) => r.text());
    assert.equal((await fetch(base + '/api/candidates/' + made.data.id + '/export.zip')).status, 200);
    return [c.hasMetalsOnly, c.availability > 99, p.closed_except_to_metals, /Holds ground closed except to metals/.test(kml)];
  };
  assert.deepEqual(await read(await save(['NWNE', 'SWNE'], { commodity: 'f', name: 'f' })), [true, true, 'yes', true]);
  assert.deepEqual(await read(await save(['NWNE', 'SWNE'], { commodity: 'ree', name: 'ree' })), [false, true, 'no', false], 'rare earths are metals (owner)');
  assert.deepEqual(await read(await save(['NWNE'], { commodity: 'au' })), [false, true, 'no', false], 'no doubt for gold');
  assert.deepEqual(await read(await save(['SWNE'], { commodity: 'f', name: 'elsewhere' })), [false, true, 'no', false]);
  // The check after a sync keeps the mark right.
  await db.query("UPDATE land.withdrawal SET effect = 'open'");
  await syncCandidates(db);
  assert.ok((await send('/api/candidates')).data.candidates.every((c) => !c.hasMetalsOnly));
});

test('a withdrawal without an outline that names the ground is told while outlining, on the candidate and in its files', async () => {
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, case_name, product_code, disposition, mineral_segregation, first_seen, last_seen, land_description) VALUES
    ('BLM', 'U1', 'Hidden Reservoir', '231201', 'Authorized', NULL, now(), now(), 'NV 21 0260N 0480E 011 1 ALL|NV 21 0260N 0480E 001 1 ALL'),
    ('BLM', 'U2', 'Metals spared', '231104', 'Authorized', 'CLSD-EXCP METALIFRUS MNG', now(), now(), 'NV 21 0260N 0480E 001 1 ALL'),
    ('BLM', 'U3', 'Elsewhere', '231201', 'Authorized', NULL, now(), now(), 'NV 21 0260N 0480E 010 1 ALL|NV 21 0250N 0480E 001 1 ALL'),
    ('BLM', 'U4', 'Doubtful', '234400', 'Authorized', 'NONE', now(), now(), 'NV 21 0260N 0480E 001 1 ALL')`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  const { cells } = (await open()).data.townships[0];
  assert.deepEqual(cells.find((c) => c.id === cellId('SWNE')).unmapped.map((w) => [w.name, w.effect, w.plat_effect]), [['Hidden Reservoir', 'closes', null], ['Metals spared', 'closes_nonmetallic', null], ['Doubtful', 'open', 'closes']]);
  const east = cells.find((c) => c.section === S2 && c.label === 'NWNW');
  assert.deepEqual(east.unmapped, []);
  const read = async (made) => {
    assert.equal(made.status, 201);
    const c = (await send('/api/candidates/' + made.data.id)).data;
    const card = (await send('/api/candidates')).data.candidates.find((x) => x.id === c.id);
    const files = [];
    for (const format of ['geojson', 'kml', 'zip']) files.push(Buffer.from(await (await fetch(base + '/api/candidates/' + c.id + '/export.' + format)).arrayBuffer()));
    const dbf = Object.entries(unzip(files.pop())).find(([name]) => name.endsWith('_outline.dbf'))[1];
    return [c.unmapped.map((w) => [w.case_number, w.sections]), c.platChecks.map((w) => w.case_number), card.unmapped, [...files, dbf].map((b) => /A withdrawal without an outline may close it\..*before staking\./s.test(b.toString()))];
  };
  assert.deepEqual(await read(await save(['SWNE', east.id])), [[['U1', ['01']]], ['U4'], 1, [true, true, true]]);
  assert.deepEqual(await read(await save(['SWNE'], { commodity: 'f' })), [[['U1', ['01']], ['U2', ['01']]], ['U4'], 2, [true, true, true]]);
  assert.deepEqual(await read(await save([east.id])), [[], [], 0, [false, false, false]]);
});

test('a section without a number on record is warned of withdrawals that name sections not on record', async () => {
  await db.query('UPDATE land.section SET label = NULL WHERE section_id = $1', [S2]);
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, case_name, product_code, disposition, mineral_segregation, first_seen, last_seen, land_description) VALUES
    ('BLM', 'U5', 'Not on record', '231201', 'Authorized', NULL, now(), now(), 'NV 21 0260N 0480E 009 1 ALL'), ('BLM', 'U6', 'Section one', '231201', 'Authorized', NULL, now(), now(), 'NV 21 0260N 0480E 001 1 ALL')`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  const { cells } = (await open()).data.townships[0];
  const names = (section) => cells.find((c) => c.section === section).unmapped.map((w) => w.name);
  assert.deepEqual([names(S1), names(S2), names(S3)], [['Section one'], ['Not on record'], []]);
});

test('an outline can begin on one section, by its id', async () => {
  const { status, data } = await open({ section: S2 });
  assert.deepEqual([status, data.picked, data.townships.map((t) => t.plss)], [200, [], [T]]);
  assert.ok(data.townships[0].cells.some((c) => c.section === S2));
  assert.equal((await open({ section: 'NV990260N0480E0SN010' })).status, 404);
});

test('ground that a withdrawal may close stays open, with the warning on the page and in every file', async () => {
  await open();
  await db.query(`INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, mineral_segregation, first_seen, last_seen, geom) VALUES
    ('BLM', 'W3', '234400', 'Authorized', 'NONE', now(), now(), ${box(-117 + 2 * w, 39 + 3 * h, w, h)})`);
  await db.query('SELECT land.apply_withdrawal_rules()');
  const cellNow = async (cell) => (await open()).data.townships[0].cells.find((x) => x.id === cellId(cell));
  assert.deepEqual([(await cellNow('NWNE')).plat, (await cellNow('NWNE')).metal, (await cellNow('SWNE')).plat], [1, 'free', 0], 'told while outlining');
  const read = async (cell, name = cell, commodity = 'au') => {
    const made = await save([cell], { name, commodity });
    assert.equal(made.status, 201);
    const c = (await send('/api/candidates/' + made.data.id)).data;
    const file = async (format) => Buffer.from(await (await fetch(base + '/api/candidates/' + made.data.id + '/export.' + format)).arrayBuffer());
    const warns = [await file('geojson'), await file('kml')].map((b) => /Part of it may not be open/.test(b.toString()));
    const dbf = Object.entries(unzip(await file('zip'))).find(([name]) => name.endsWith('_outline.dbf'))[1].toString();
    warns.push(/Part of it may not be open.*before staking\./.test(dbf));
    return [c.availability > 99, (c.candidate ?? c).platChecks.map((x) => x.case_number), (c.candidate ?? c).withdrawals.some((x) => x.case_number === 'W3'), ...warns];
  };
  assert.deepEqual(await read('NWNE'), [true, ['W3'], false, true, true, true]);
  assert.deepEqual(await read('SWNE'), [true, [], false, false, false, false], 'the cell beside it only touches');
  // A reserve that would leave the ground open to metals anyway is no doubt for gold.
  await db.query("UPDATE land.withdrawal SET product_code = '231104' WHERE case_number = 'W3'");
  await db.query('SELECT land.apply_withdrawal_rules()');
  assert.deepEqual(await read('NWNE', 'again'), [true, [], false, false, false, false]);
  assert.deepEqual(await read('NWNE', 'fluorite', 'f'), [true, ['W3'], false, true, true, true]);
  // An area whose own law may close it warns the same way, whatever the mineral, and is no Wilderness Study Area.
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, law, plat_note, geom) VALUES
    ('other', 'Maybe Refuge', 'USFS', 'usfs_designated', false, 'Law 3', 'A court may.', ${box(-117 + 2 * w, 39 + 3 * h, w, h)})`);
  assert.deepEqual([(await cellNow('NWNE')).plat, (await cellNow('NWNE')).metal], [1, 'free']);
  assert.deepEqual(await read('NWNE', 'by law'), [true, ['Maybe Refuge'], false, true, true, true]);
  // Ground that is closed anyway carries no doubt.
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('other', 'Shut', 'USFS', 'usfs_designated', true, ${box(-117 + 2 * w, 39 + 3 * h, w / 2, h)})`);
  assert.equal(Math.round(100 * (await cellNow('NWNE')).plat), 50);
  const saved = (await send('/api/candidates')).data.candidates.find((c) => c.name === 'by law');
  assert.equal(saved.inStudyArea, false);
});

test('a claimed or closed cell is never saved, whatever the page sends', async (t) => {
  await open();
  const refused = await save(['SWNE', 'SENE', 'SWSW', 'SESE']);
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /2 covered by active claims and 1 closed to gold/);
  assert.deepEqual(refused.data.cells.map((c) => c.id + ' ' + c.state).sort(), [cellId('SENE') + ' claimed', cellId('SESE') + ' closed', cellId('SWSW') + ' claimed'].sort());
  await db.query("UPDATE app.commodity SET is_metal = false WHERE code = 'f'");
  t.after(() => db.query("UPDATE app.commodity SET is_metal = true WHERE code = 'f'"));
  assert.equal((await save(['NWNE'], { commodity: 'f' })).status, 409, 'closed except to metals');
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.candidate'))[0].n, 0);
  const { id } = (await save(['NWNE'])).data;
  assert.equal((await send('/api/candidates/' + id, 'PUT', { commodity: 'f', name: 'Changed' })).status, 409);
  assert.deepEqual(await rows('SELECT name, commodity_code FROM app.candidate'), [{ name: 'Pequop North', commodity_code: 'au' }], 'a refused change changes nothing');
  assert.equal((await send('/api/candidates/' + id, 'PUT', { cells: [cellId('NWNE'), cellId('SENE')] })).status, 409);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.candidate_cell'))[0].n, 1);
  for (const wrong of [{ cells: [] }, { cells: 'x' }, { name: '' }, { name: 'x'.repeat(121) }, { commodity: 'zz' }]) {
    assert.equal((await send('/api/candidates', 'POST', { name: 'A', commodity: 'au', cells: [cellId('SWNE')], ...wrong })).status, 400);
  }
  assert.equal((await save([T + 'SN010ANOWHERE'])).status, 409);
});

test('after a sync, new claims and closures mark the candidate and alert once', async () => {
  await open();
  const { id } = (await save(['SWNE', 'NENW', 'SENW'])).data;
  const { id: put } = (await save(['SENW'], { name: 'Put away' })).data;
  await send('/api/candidates/' + put, 'PUT', { status: 'Rejected' });
  await syncCandidates(db);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.alert'))[0].n, 0);

  await db.query("INSERT INTO claims.claimant (id, name_raw, name_norm, is_masked) VALUES (1, 'BIG GOLD LLC', 'BIG GOLD', false)");
  await claim('NV9', box(-117 + w, 39 + 2 * h, w, h));
  await db.query("INSERT INTO claims.claim_owner (serial_number, holders, tier, claimant_id) VALUES ('NV9', 1, 'untracked', 1)");
  const run = await syncCandidates(db);
  assert.match(run.message, /2 candidates checked, 4 cells\. 2 overlap .* 1 alert raised/);
  const alerts = (await send('/api/activity')).data.candidates;
  assert.equal(alerts[0].candidateCommodity, 'au', 'the link to the map shows its commodity');
  assert.equal(alerts.length, 1, 'none for the rejected one');
  assert.deepEqual([alerts[0].candidateId, alerts[0].n, alerts[0].state, alerts[0].detail.name, alerts[0].detail.claimed, alerts[0].detail.closed], [id, 1, 'NV', 'Pequop North', 1, 0]);
  assert.deepEqual(alerts[0].detail.claims, [{ serial: 'NV9', name: 'BAR NV9', holder: 'BIG GOLD', inferred: false }]);
  const marked = (await send('/api/candidates/' + id)).data;
  assert.deepEqual([marked.cells, marked.claimed, marked.claimsOn.map((c) => c.serial)], [3, 1, ['NV9']], 'the outline itself is unchanged');
  assert.equal((await send('/api/candidates/' + put)).data.claimed, 1);

  await syncCandidates(db);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.alert'))[0].n, 1, 'not again for the same cell');
  // Another cell closes: news again. The first claim closes: the mark goes.
  await db.query(`INSERT INTO land.designation (kind, name, agency, source_code, closes_land, geom) VALUES ('acec', 'New', 'BLM', 'blm_acec', true, ${box(-117 + w, 39 + 3 * h, w, h)})`);
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'NV9'");
  await syncCandidates(db);
  assert.deepEqual(await rows('SELECT n, detail->>\'claimed\' AS claimed, detail->>\'closed\' AS closed FROM app.alert ORDER BY id'), [{ n: 1, claimed: '1', closed: '0' }, { n: 1, claimed: '0', closed: '1' }]);
  const now = (await send('/api/candidates/' + id)).data;
  assert.deepEqual([now.claimed, now.closed], [0, 1]);
  // The outline can be saved again only without that cell; saving it clears the mark.
  assert.equal((await send('/api/candidates/' + id, 'PUT', { cells: [cellId('SWNE'), cellId('NENW')] })).status, 409);
  assert.equal((await send('/api/candidates/' + id, 'PUT', { cells: [cellId('SWNE'), cellId('SENW')] })).status, 200);
  assert.deepEqual((await rows('SELECT count(*)::int AS n FROM app.candidate_cell WHERE conflict IS NOT NULL AND candidate_id = $1', [id]))[0].n, 0);
  await send('/api/candidates/' + id, 'DELETE');
  assert.equal((await send('/api/activity')).data.candidates.length, 2, 'alerts outlive the candidate');
});

test('claims whose text names the ground but that BLM draws elsewhere are told everywhere, and close nothing', async () => {
  await open();
  const { id } = (await save(['SWNE'])).data;
  const read = async () => (await send('/api/candidates/' + id)).data;
  const before = await read();
  assert.deepEqual(before.namedClaims, []);
  for (const n of ['A', 'B']) await claim('AWAY' + n, box(-117 + 2 * W, 39, w, h), { type: 'lode' });
  await claim('OLD', box(-117 + 2 * W, 39, w, h), { type: 'lode', open: false });
  await db.query(`INSERT INTO claims.claim_named_section VALUES ('AWAYA', '${S1}', 800), ('AWAYB', '${S1}', 1200), ('OLD', '${S1}', 900), ('AWAYA', '${S2}', 300)`);
  const full = await read();
  assert.deepEqual(full.namedClaims.map((n) => [n.serial, n.metres, n.sections]), [['AWAYA', 800, ['01']], ['AWAYB', 1200, ['01']]]);
  assert.deepEqual([full.claimed, full.partClaimed, full.availability], [before.claimed, before.partClaimed, before.availability]);
  assert.equal((await send('/api/candidates')).data.candidates.find((c) => c.id === id).namedClaims, 2);
  const cells = (await open()).data.townships[0].cells;
  assert.deepEqual([cells.find((c) => c.id === cellId('SWNE')).named, cells.find((c) => c.id === cellId('SWNE')).metal], [['AWAYA', 'AWAYB'], 'free']);
  // One that is drawn on another of its cells counts there, and is no warning.
  await claim('HERE', box(-117 + W + w, 39, w, h), { type: 'lode' });
  await db.query(`INSERT INTO claims.claim_named_section VALUES ('HERE', '${S1}', 300)`);
  const east = (await open()).data.townships[0].cells.filter((c) => c.section === S2);
  assert.deepEqual(east.filter((c) => c.namedDrawn.includes('HERE')).length, 1);
  assert.equal((await read()).namedClaims.length, 3);
  const beside = east.find((c) => c.namedDrawn.includes('HERE')).id;
  await db.query('INSERT INTO app.candidate_cell (candidate_id, qq_id) VALUES ($1, $2)', [id, beside]);
  await db.query(`UPDATE app.candidate SET geom = ST_Multi(ST_Union(geom, ${box(-117 + W + w, 39, w, h)})) WHERE id = ${id}`);
  assert.deepEqual((await read()).namedClaims.map((n) => [n.serial, n.metres]), [['AWAYA', 300], ['AWAYB', 1200]]);
  await db.query('DELETE FROM app.candidate_cell WHERE qq_id = $1', [beside]);
  await db.query("DELETE FROM claims.claim WHERE serial_number = 'HERE'");
  const p = (await fetch(base + '/api/candidates/' + id + '/export.geojson').then((r) => r.json())).features[0].properties;
  assert.match(p.claims_named_here_drawn_elsewhere, /^AWAYA .*; AWAYB /);
  assert.match(await fetch(base + '/api/candidates/' + id + '/export.kml').then((r) => r.text()), /Active claims drawn elsewhere name its sections/);
  assert.equal((await fetch(base + '/api/candidates/' + id + '/export.zip')).status, 200);
});

test('beside a claim whose place BLM only names, ground stays pickable, with the warning everywhere', async () => {
  // Two lodes named for the north east quarter: 41.3 of its 160 acres. One without a shape: 20.66 acres somewhere in section 1.
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'NV1'");
  for (const n of ['L1', 'L2']) await claim(n, box(-117 + 2 * w, 39 + 2 * h, 2 * w, 2 * h), { type: 'lode', acres: 20.66 });
  const cell = async (name) => (await open()).data.townships[0].cells.find((c) => c.id === cellId(name));
  let c = await cell('SWNE');
  assert.equal(c.metal, 'part_claimed');
  assert.ok(Math.abs(c.used - 41.32 / 160) < 0.01 && Math.abs(c.availMetal - (1 - c.used)) < 0.01, 'what two lodes leave: ' + c.availMetal);
  assert.equal((await cell('SENW')).metal, 'free');
  await claim('P1', null, { type: 'lode', acres: 20.66 });
  await db.query(`INSERT INTO claims.claim_placement (serial_number, section_id, quarters, basis, reading, geom) VALUES ('P1', '${S1}', '{SW}', 'listed_section', 'as_written', ${box(-117, 39, 2 * w, 2 * h)})`);
  c = await cell('SENW');
  assert.deepEqual([c.metal, c.claims, Math.round(100 * c.used)], ['part_claimed', 1, 3], 'the quarter listed for it is not sure');

  const { id } = (await save(['SWNE', 'SENW'])).data;
  const read = async () => (await send('/api/candidates/' + id)).data;
  let full = await read();
  assert.deepEqual([full.partClaimed, full.claimed, full.newClaims, full.cellList.map((x) => [x.label, x.now, x.claims, x.claimsSaved])], [true, 0, 0, [['SENW', 'part_claimed', 1, 1], ['SWNE', 'part_claimed', 3, 3]]]);
  assert.deepEqual(full.claimsOn.map((x) => x.serial).sort(), ['L1', 'L2', 'P1']);
  const p = (await fetch(base + '/api/candidates/' + id + '/export.geojson').then((r) => r.json())).features[0].properties;
  assert.equal(p.cells_partly_claimed, 2);
  assert.match(p.active_claims, /L1 BAR L1, holder not known; L2/);
  assert.match(await fetch(base + '/api/candidates/' + id + '/export.kml').then((r) => r.text()), /Partly claimed: .*county records/);
  assert.equal((await fetch(base + '/api/candidates/' + id + '/export.zip')).status, 200);
  await syncCandidates(db);
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.alert'))[0].n, 0, 'the claims it was saved beside are no news');

  // One more claim named for the quarter is news, once; five more fill it.
  await claim('L3', box(-117 + 2 * w, 39 + 2 * h, 2 * w, 2 * h), { type: 'lode', acres: 20.66 });
  await syncCandidates(db);
  await syncCandidates(db);
  full = await read();
  assert.deepEqual([full.claimed, full.newClaims, (await rows('SELECT count(*)::int AS n FROM app.alert'))[0].n], [0, 1, 1]);
  assert.equal((await send('/api/candidates/' + id, 'PUT', { cells: [cellId('SWNE'), cellId('SENW')] })).status, 200, 'saved again with the claim known');
  assert.equal((await read()).newClaims, 0);
  // One closes and another takes its place: their number stays, and it is news all the same.
  await db.query("UPDATE claims.claim SET is_open = false WHERE serial_number = 'L3'");
  await claim('L9', box(-117 + 2 * w, 39 + 2 * h, 2 * w, 2 * h), { type: 'lode', acres: 20.66 });
  await syncCandidates(db);
  assert.equal((await read()).newClaims, 1);
  const last = (await rows('SELECT detail FROM app.alert ORDER BY id DESC LIMIT 1'))[0].detail;
  assert.deepEqual([last.claimed, last.partClaimed, last.closed], [0, 1, 0], 'partly claimed is not told as claimed');
  for (const n of ['L4', 'L5', 'L6', 'L7', 'L8']) await claim(n, box(-117 + 2 * w, 39 + 2 * h, 2 * w, 2 * h), { type: 'lode', acres: 20.66 });
  assert.equal((await cell('SWNE')).metal, 'claimed');
  assert.equal((await save(['SWNE'], { name: 'Full' })).status, 409);
});

test('the ground of a closed claim is offered as a first outline', async () => {
  await db.query(`INSERT INTO claims.closed_claim (serial_number, claim_name, geo_state, closed_about, closed_basis, first_seen, last_seen, is_listed, plss_id, geom) VALUES
    ('OLD1', 'OLD BAR', 'NV', now(), 'blm_modified', now(), now(), true, '${T}', ${box(-117 + w, 39 + 2 * h, 2 * w, 1.3 * h)}), ('OLD2', 'NO SHAPE', 'NV', now(), 'blm_modified', now(), now(), true, NULL, NULL)`);
  const { data } = await open({ closed: 'OLD1' });
  assert.deepEqual([data.name, data.picked], ['OLD BAR', [cellId('SENW'), cellId('SWNE')]]);
  // One of a quarter of a cell: the cell it covers most.
  await db.query(`UPDATE claims.closed_claim SET geom = ${box(-117 + 1.9 * w, 39 + 2 * h, 0.4 * w, 0.6 * h)} WHERE serial_number = 'OLD1'`);
  const small = (await open({ closed: 'OLD1' })).data;
  assert.deepEqual([small.picked, small.small], [[cellId('SWNE')], true]);
  assert.equal((await open({ closed: 'OLD2' })).status, 400);
  assert.equal((await open({ closed: 'NOPE' })).status, 404);
});

test('sections are cut in four each way, and odd ground by its size', () => {
  const names = cutSection({ type: 'MultiPolygon', coordinates: [ring(-117, 39, W, H).coordinates] }).map((c) => c.label);
  assert.deepEqual(names.slice(0, 5), ['NWNW', 'NENW', 'NWNE', 'NENE', 'SWNW']);
  assert.equal(names[15], 'SESE');
  assert.deepEqual(cutSection({ type: 'MultiPolygon', coordinates: [ring(-117, 39, W / 2, H / 4).coordinates] }).map((c) => c.label), ['Part 1', 'Part 2']);
  const whole = cutSection({ type: 'MultiPolygon', coordinates: [ring(-117, 39, 6 * W, 6 * H).coordinates] });
  assert.equal(whole.length, 576, 'an unsurveyed township in one piece is cut to 40 acres too');
  assert.deepEqual(cutSection({ type: 'MultiPolygon', coordinates: [ring(-117, 39, 20 * W, 20 * H).coordinates] }), []);
});

test('ground without sections, slivers, and land that was never loaded', async () => {
  blm.features.push(feature(S1, 'B', 'SLIVER', ring(-117, 39, w / 20, h / 20)));
  await open();
  assert.equal((await rows("SELECT count(*)::int AS n FROM land.quarter_quarter WHERE label = 'SLIVER'"))[0].n, 0, 'a sliver could hide a claim');
  await db.query('TRUNCATE land.quarter_quarter, land.township_cells CASCADE');
  await db.query('DELETE FROM land.section');
  const { data } = await open();
  assert.equal(data.townships[0].cells.length, 48);
  const free = data.townships[0].cells.find((c) => c.metal === 'free');
  assert.equal(free.section, T);
  await scoreSections();
  const { id } = (await save([free.id])).data;
  const saved = (await send('/api/candidates/' + id)).data;
  assert.deepEqual([saved.places[0].sections, saved.evidence.rank, saved.sections], [[], null, []]);
  // A block far larger than a township is refused, and nothing is kept of it.
  await db.query('TRUNCATE land.quarter_quarter, land.township_cells CASCADE');
  await db.query(`UPDATE land.township SET geom = ${box(-117, 39, 1, 1)}`);
  assert.equal((await open()).status, 409);
  assert.equal((await rows('SELECT count(*)::int AS n FROM land.township_cells'))[0].n, 0);

  await db.query("DELETE FROM meta.sync_run WHERE source_code = 'blm_withdrawals'");
  const refused = await open();
  assert.equal(refused.status, 409);
  assert.match(refused.data.error, /Still to load: withdrawals/);
});

test('a change under way when the check starts is not missed', async () => {
  await open();
  const { id } = (await save(['SENW'])).data;
  const other = await connect({ database: scratch.name });
  await other.query('BEGIN');
  await other.query('SELECT pg_advisory_xact_lock_shared($1)', [EDIT_LOCK]);
  await other.query("UPDATE app.candidate SET commodity_code = 'ag' WHERE id = $1", [id]);
  await claim('NV9', box(-117 + w, 39 + 2 * h, w, h));
  const check = syncCandidates(db);
  await new Promise((resolve) => setTimeout(resolve, 300));
  await other.query('COMMIT');
  await other.end();
  await check;
  assert.equal((await rows('SELECT count(*)::int AS n FROM app.alert'))[0].n, 1);
});

// ---------------------------------------------------------------- export

// The files inside a zip, read by its own directory, as another program would.
function unzip(data) {
  const end = data.length - 22;
  assert.equal(data.readUInt32LE(end), 0x06054b50);
  const files = {};
  let at = data.readUInt32LE(end + 16);
  for (let i = 0; i < data.readUInt16LE(end + 10); i += 1) {
    assert.equal(data.readUInt32LE(at), 0x02014b50);
    const [crc, packed, size, nameLength] = [data.readUInt32LE(at + 16), data.readUInt32LE(at + 20), data.readUInt32LE(at + 24), data.readUInt16LE(at + 28)];
    const start = data.readUInt32LE(at + 42);
    const name = data.toString('utf8', at + 46, at + 46 + nameLength);
    assert.equal(data.readUInt32LE(start), 0x04034b50);
    const from = start + 30 + data.readUInt16LE(start + 26) + data.readUInt16LE(start + 28);
    const content = zlib.inflateRawSync(data.subarray(from, from + packed));
    assert.equal(content.length, size);
    if (zlib.crc32) assert.equal(zlib.crc32(content), crc);
    files[name] = content;
    at += 46 + nameLength;
  }
  return files;
}

test('a candidate is exported as GeoJSON, KML and Shapefile', async () => {
  await open();
  const { id } = (await save(['SENW', 'SWNE', 'NENW', 'NWNE', 'NWSE'], { name: 'Tom & "Jerry" <Ñandú>/..' })).data;
  const get = async (format) => { const r = await fetch(base + '/api/candidates/' + id + '/export.' + format); return { r, data: Buffer.from(await r.arrayBuffer()) }; };

  const geo = await get('geojson');
  assert.match(geo.r.headers.get('content-disposition'), /attachment; filename="?Tom-Jerry-Nandu.geojson"?/);
  const parsed = JSON.parse(geo.data);
  assert.deepEqual([parsed.features.length, parsed.features[0].properties.name, parsed.features[0].properties.cells, parsed.features[0].properties.conflicts], [1, 'Tom & "Jerry" <Ñandú>/..', 5, 0]);
  const signed = (r) => r.slice(1).reduce((sum, p, i) => sum + (r[i][0] * p[1] - p[0] * r[i][1]), 0);
  assert.ok(signed(parsed.features[0].geometry.coordinates[0][0]) > 0, 'outer rings counterclockwise');
  const area = (await rows('SELECT ST_Area(ST_GeomFromGeoJSON($1)::geography) / 4046.8564224 AS a', [JSON.stringify(parsed.features[0].geometry)]))[0].a;
  assert.ok(Math.abs(area - parsed.features[0].properties.acres) < 0.5);

  const kml = (await get('kml')).data.toString();
  assert.ok(kml.includes('<name>Tom &#38; &#34;Jerry&#34; &#60;Ñandú&#62;/..</name>'));
  assert.equal(kml.match(/<Placemark>/g).length, 6);
  const fromKml = (await rows("SELECT ST_Area(ST_GeomFromKML(substring($1 from '<MultiGeometry>.*?</MultiGeometry>'))::geography) / 4046.8564224 AS a", [kml]))[0].a;
  assert.ok(Math.abs(fromKml - area) < 0.5);

  const files = unzip((await get('zip')).data);
  assert.deepEqual(Object.keys(files).sort(), ['cells', 'outline'].flatMap((layer) => ['cpg', 'dbf', 'prj', 'shp', 'shx'].map((ext) => 'Tom-Jerry-Nandu_' + layer + '.' + ext)));
  const shp = files['Tom-Jerry-Nandu_cells.shp'];
  assert.deepEqual([shp.readInt32BE(0), shp.readInt32BE(24) * 2, shp.readInt32LE(28), shp.readInt32LE(32)], [9994, shp.length, 1000, 5]);
  const shx = files['Tom-Jerry-Nandu_cells.shx'];
  assert.equal((shx.length - 100) / 8, 5);
  for (let i = 0; i < 5; i += 1) {
    const at = shx.readInt32BE(100 + 8 * i) * 2;
    assert.deepEqual([shp.readInt32BE(at), shp.readInt32BE(at + 4)], [i + 1, shx.readInt32BE(104 + 8 * i)]);
    const parts = shp.readInt32LE(at + 8 + 36);
    const points = Array.from({ length: shp.readInt32LE(at + 8 + 40) }, (_, k) => [shp.readDoubleLE(at + 52 + 4 * parts + 16 * k), shp.readDoubleLE(at + 60 + 4 * parts + 16 * k)]);
    assert.ok(signed(points) < 0, 'outer rings clockwise');
  }
  const table = files['Tom-Jerry-Nandu_outline.dbf'];
  assert.equal(table.readUInt32LE(4), 1);
  assert.equal(table.length, table.readUInt16LE(8) + table.readUInt16LE(10) + 1);
  assert.equal(table.toString('utf8', table.readUInt16LE(8) + 1, table.readUInt16LE(8) + 121).trim(), 'Tom & "Jerry" <Ñandú>/..');

  assert.equal(parsed.features[0].properties.county, 'not loaded yet');
  assert.equal(parsed.features[0].properties.legal_description, 'Mount Diablo Meridian, T. 26 N., R. 48 E., sec. 1, W1/2NE1/4, E1/2NW1/4, NW1/4SE1/4');

  // A claim since the last check, and private land, are told.
  await claim('NV9', box(-117 + w, 39 + 2 * h, w, h));
  const { id: mixed } = (await save(['NWNW'], { name: 'Mixed' })).data;
  assert.equal(JSON.parse((await get('geojson')).data).features[0].properties.conflicts, 1);
  assert.match((await get('kml')).data.toString(), /1 of its cells now overlap/);
  assert.equal((await fetch(base + '/api/candidates/' + mixed + '/export.geojson').then((r) => r.json())).features[0].properties.private_land, 'yes');
  assert.equal((await fetch(base + '/api/candidates/' + mixed + '/export.geojson').then((r) => r.json())).features[0].properties.private_over_federal_minerals, 'not mapped');
  assert.equal((await fetch(base + '/api/candidates/' + id + '/export.dwg')).status, 404);
  assert.equal((await fetch(base + '/api/candidates/999999/export.kml')).status, 404);
});

test('a file names the legal description and the counties, and a county line close by', async () => {
  await open();
  // The line between Eureka and Lander runs through the middle of NENW; Elko begins 100 metres north of section 1.
  const line = -117 + 1.5 * w;
  await db.query(`INSERT INTO land.county VALUES ('1', 'NV', 'Lander County', ${box(line - 2, 38, 2, 1 + H + 0.0009)}), ('2', 'NV', 'Eureka County', ${box(line, 38, 2, 1 + H + 0.0009)}), ('3', 'NV', 'Elko County', ${box(line - 2, 39 + H + 0.0009, 4, 1)}), ('4', 'NV', 'Nye County', ${box(-117, 36, 1, 1)})`);
  const { id } = (await save(['NENW', 'NWNE', 'Lot'], { cells: [cellId('NENW'), cellId('NWNE'), S1 + 'LL1', S2 + '~NENE', S3 + 'ASWSW'] })).data;
  const get = async (format) => Buffer.from(await (await fetch(base + '/api/candidates/' + id + '/export.' + format)).arrayBuffer());
  const p = JSON.parse(await get('geojson')).features[0].properties;
  assert.equal(p.county, 'Eureka County, NV; Lander County, NV');
  assert.equal(p.county_line_near, 'Elko County, NV');
  const legal = 'T. 26 N., R. 48 E., sec. 1, lot 1, NW1/4NE1/4, NE1/4NW1/4; sec. 2 (not surveyed), approximately NE1/4NE1/4; sec. 3, SW1/4SW1/4';
  assert.equal(p.legal_description, 'Mount Diablo Meridian, ' + legal);

  const kml = (await get('kml')).toString();
  assert.ok(kml.includes(legal + '. County: Eureka County, NV; Lander County, NV. The line of Elko County, NV is within 200 metres'));
  assert.ok(kml.includes('<Data name="legal_description"><value>T. 26 N., R. 48 E., sec. 2 (not surveyed), approximately NE1/4NE1/4</value>'));

  // A table of a Shapefile, as another program reads it.
  const read = (data) => {
    const [head, size] = [data.readUInt16LE(8), data.readUInt16LE(10)];
    const fields = [];
    for (let at = 32; data[at] !== 0x0d; at += 32) fields.push([data.toString('ascii', at, at + 11).replace(/\0.*/, ''), data[at + 16]]);
    return Array.from({ length: data.readUInt32LE(4) }, (_, i) => {
      let at = head + i * size + 1;
      return Object.fromEntries(fields.map(([name, width]) => { const value = data.toString('utf8', at, at + width).trim(); at += width; return [name, value]; }));
    });
  };
  const files = unzip(await get('zip'));
  const [outline] = read(files['Pequop-North_outline.dbf']);
  assert.deepEqual([outline.COUNTY, outline.COUNTYNEAR, outline.MERIDIAN], ['Eureka County, NV; Lander County, NV', 'Elko County, NV', 'Mount Diablo Meridian']);
  assert.equal(outline.LEGAL, 'T. 26 N., R. 48 E., sec. 1, lot 1, NW1/4NE1/4, NE1/4NW1/4; T. 26 N., R. 48 E., sec. 2 (not surveyed), approximately NE1/4NE1/4; T. 26 N., R. 48 E., sec. 3, SW1/4SW1/4');
  const cells = read(files['Pequop-North_cells.dbf']);
  assert.equal(cells.length, 5);
  assert.equal(cells.find((x) => x.CELL === cellId('NENW')).COUNTY.split('; ').length, 2);
  assert.equal(cells.find((x) => x.CELL === S3 + 'ASWSW').LEGAL, 'T. 26 N., R. 48 E., sec. 3, SW1/4SW1/4');
});
