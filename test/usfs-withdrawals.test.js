// The ArcGIS Hub client, and the Forest Service withdrawals against a scratch database.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { connect } = require('../src/db');
const { createHubClient } = require('../src/hub');
const { syncUsfsWithdrawals, kindOf, statedEffect } = require('../src/sync/usfs-withdrawals');
const { syncWithdrawals } = require('../src/sync/withdrawals');
const { createScratchDatabase } = require('./helpers/scratch-database');

// ------------------------------------------------------------- the client

const ADDRESS = 'https://hub.arcgis.com/api/download/v1/items/a953e647849a4dee962267719990fd2b/geojson';
const FILE = 'https://hub.arcgis.com/file';
const MADE = 'Fri, 25 Dec 2026 14:28:37 GMT';
const reply = (body, { status = 200, headers = {} } = {}) =>
  new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
const file = (count, headers = { 'last-modified': MADE }) =>
  reply({ type: 'FeatureCollection', features: Array(count).fill({ type: 'Feature' }) }, { headers });

// Answers one request after another; `asked` keeps the addresses.
function hubOf(replies, options = {}) {
  const asked = [];
  let clock = 0;
  const client = createHubClient({
    fetch: async (url, init) => {
      asked.push(url);
      assert.equal(init.redirect, 'manual');
      const next = replies.length > 1 ? replies.shift() : replies[0];
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next() : next;
    },
    sleep: async (ms) => { clock += ms; },
    now: () => clock,
    ...options,
  });
  return { ...client, asked };
}

test('hub: waits for the copy, then gives its records and date', async () => {
  const waits = [];
  const hub = hubOf([
    reply({ status: 'Pending' }, { status: 202 }),
    reply({ status: 'PagingData', recordCount: 3 }, { status: 202 }),
    reply({ status: 'Completed', resultUrl: FILE }), file(3),
  ]);
  const r = await hub.download(ADDRESS, { where: "region = '01'", onWait: async (n) => { waits.push(n); } });
  assert.equal(r.features.length, 3);
  assert.equal(r.date.toISOString(), '2026-12-25T14:28:37.000Z');
  assert.deepEqual(waits, [undefined, 3]);
  assert.match(hub.asked[0], /redirect=false.*where=region/);
});

test('hub: a copy that stays in preparation is given up after the time allowed', async () => {
  const hub = hubOf([() => reply({ status: 'Pending' }, { status: 202 })]);
  await assert.rejects(hub.download(ADDRESS, { waitMs: 60000 }), /still preparing the copy after 1 minutes/);
  assert.equal(hub.asked.length, 7);
});

test('hub: a file with fewer records than Hub listed is refused', async () => {
  const hub = hubOf([reply({ status: 'PagingData', recordCount: 4 }, { status: 202 }), reply({ resultUrl: FILE }), file(3)]);
  await assert.rejects(hub.download(ADDRESS), /holds 3 of the 4 records/);
});

test('hub: only its own download address, and only safe addresses in replies', async () => {
  const hub = hubOf([file(1)]);
  await assert.rejects(hub.download('https://hub.arcgis.com/api/other'), /not an ArcGIS Hub download address/);
  assert.equal(hub.asked.length, 0);
  for (const resultUrl of ['http://hub.arcgis.com/file', 'https://example.com/file', 'https://arcgis.com.example.com/f', 'file:///c:/x', 'https://hub.arcgis.com:8443/x']) {
    const bad = hubOf([reply({ resultUrl })]);
    await assert.rejects(bad.download(ADDRESS), /not allowed/, resultUrl);
    assert.equal(bad.asked.length, 1);
  }
  const redirected = hubOf([reply({ resultUrl: FILE }), reply(null, { status: 302, headers: { location: 'http://127.0.0.1/' } })]);
  await assert.rejects(redirected.download(ADDRESS), /not allowed/);
});

test('hub: a redirect to its file store is followed', async () => {
  const hub = hubOf([reply({ resultUrl: FILE }), reply(null, { status: 302, headers: { location: 'https://store.s3.amazonaws.com/f' } }), file(2)]);
  assert.equal((await hub.download(ADDRESS)).features.length, 2);
  assert.equal(hub.asked[2], 'https://store.s3.amazonaws.com/f');
});

test('hub: too large, undated, cut short and failed copies are refused; a dropped connection is tried again', async () => {
  const ready = () => reply({ resultUrl: FILE });
  await assert.rejects(hubOf([ready(), file(50)], { maxBytes: 200 }).download(ADDRESS), /larger than/);
  await assert.rejects(hubOf([ready(), file(1, {})]).download(ADDRESS), /how old/);
  await assert.rejects(hubOf([ready(), () => reply('{"type":"Feat', { headers: { 'last-modified': MADE } })]).download(ADDRESS), /cut short/);
  await assert.rejects(hubOf([reply({ status: 'Failed', message: 'no luck' })]).download(ADDRESS), /could not make a copy: no luck/);
  await assert.rejects(hubOf([reply('gone', { status: 404 })]).download(ADDRESS), /HTTP 404/);
  const shaky = hubOf([new TypeError('fetch failed'), reply('busy', { status: 503 }), ready(), file(1)]);
  assert.equal((await shaky.download(ADDRESS)).features.length, 1);
});

// -------------------------------------------------------- comments and kinds

test('what a comment says about the mining laws', () => {
  for (const [comment, effect] of [
    ['Withdrawn from appropriation under the mining laws, but not from leasing under the mineral leasing laws.', 'closes'],
    ['Withdrawn from all forms of appropriation under the public land laws, including the mining but not the mineral leasing laws.', 'closes'],
    ['Withdrawn from location and entry under the U.S. mining laws.', 'closes'],
    ['This PLO withdraws 221,898.23 acres from location and entry under the mining laws.', 'closes'],
    ['Order withdraws NFS land from mining for a period of 20 years', 'closes'],
    ['This order withdraws the land from surface entry and mining, and transfers it.', 'closes'],
    ['All segregations except mineral leaseing.', 'closes'],
    ['Closed to non-metalliferous mineral entry and surface entry. Open to metalliferous entry and mineral leasing.', 'closes_nonmetallic'],
    ['Withdrawn and segregated from operation of the public land laws, but not withdrawn and segregated from the operation of the mineral laws (43 CFR 2091.5-4).', 'open'],
    ['Withdrawn from all forms of appropriation under the public land laws, but not the mining and mineral leasing laws.', 'open'],
    // Both, of different parts: cautious.
    ['Part A is not withdrawn from the mining laws. Part B is withdrawn from the mining laws.', 'closes'],
    ['Withdrawn from all forms of appropriation under the public land laws.', null],
    ['The land is to remain open to mineral leasing.', null],
    ['PEARSON MINING COMPANY', null], ['', null], [null, null],
  ]) assert.equal(statedEffect(comment), effect, comment);
});

test('kinds follow the type, the names and the purpose, whatever the letter case', () => {
  const kind = (areatype, areaname, over = {}) => kindOf({ areatype, areaname, ...over });
  for (const [type, name, expected, over] of [
    ['Power Withdrawal', 'POWERSITE RESERVE 32', 'USFS POWER'],
    ['POWER WITHDRAWAL', 'psc no. 24', 'USFS POWER'],
    ['Power Withdrawal', 'FERC WATER POWER DESIGNATION #5, S.O.', 'USFS POWER'],
    ['Withdrawal', 'ARIZONA WATER POWER DESIGNATION NO. 8', 'USFS POWER'],
    ['Withdrawal', 'PSC 143', 'USFS POWER', { withdrawal_purpose: 'Power Withdrawal' }],
    ['Power Withdrawal', 'FEDERAL POWER COMMISSION 1927', 'USFS POWER PROJECT'],
    ['Power Withdrawal', 'ANNEX CREEK, PSC 53, POWER PROJECT 2307', 'USFS POWER PROJECT'],
    ['Power Withdrawal', 'WASHINGTON WATER POWER', 'USFS POWER PROJECT'],
    ['Power Withdrawal', 'PUBLIC WATER RESERVE #107', 'USFS WATER RESERVE'],
    ['Power Withdrawal', 'PSC NO. 50', 'USFS OPEN BY ITS ORDER', { comments: 'Not withdrawn and segregated from the operation of the mineral laws' }],
    ['Power Withdrawal', 'PSC NO. 50', 'USFS CLOSED BY ITS ORDER', { comments: 'Lands closed to entry under the mining laws' }],
    ['Mineral Classification Withdrawal', 'COAL LAND CLASSIFICATION UTAH NO. 108', 'USFS COAL CLASSIFICATION'],
    ['Mineral Classification Withdrawal', 'PHOSPHATE RESERVE NO. 4', 'USFS PHOSPHATE CLASSIFICATION'],
    ['Mineral Classification Withdrawal', 'OIL & GAS LEASING WITHDRAWAL', 'USFS OIL AND GAS CLASSIFICATION'],
    ['Mineral Classification Withdrawal', 'PETROLIUM & NITROGEN CLASSIFICATION', 'USFS OIL AND GAS CLASSIFICATION'],
    ['Mineral Classification Withdrawal', 'OIL SHALE WITHDRAWAL, EO 5327', 'USFS OIL SHALE'],
    ['Mineral Classification Withdrawal', 'GEOLOGICAL SURVEY ORDER UTAH NO. 111', 'USFS GEOLOGICAL SURVEY ORDER'],
    ['Mineral Classification Withdrawal', 'USDI GEOLOGICAL SURVEY, COAL LAND', 'USFS COAL CLASSIFICATION'],
    ['Mineral Classification Withdrawal', 'Valle Vidal Protection Act of 2005', 'USFS MINERAL WITHDRAWAL'],
    ['Reclamation Withdrawal', 'WATER POWER PROJECT 627', 'USFS RECLAMATION'],
    ['Withdrawal', 'BULL RUN', 'USFS WATERSHED', { withdrawal_purpose: 'WATERSHED WITHDRAWAL' }],
    ['Withdrawal', 'A CAMP', 'USFS RECREATION', { withdrawal_purpose: 'Recreation Site' }],
    ['Withdrawal', 'NORTH FORK FEDERAL LANDS WITHDRAWAL', 'USFS WITHDRAWAL'],
    ['Something New', 'X', 'USFS WITHDRAWAL'], [null, null, 'USFS WITHDRAWAL'],
  ]) assert.equal(kind(type, name, over), expected, type + ' | ' + name);
});

// ---------------------------------------------------------------- the sync

const box = (x, y, w = 0.01, h = w) => ({
  type: 'Polygon', coordinates: [[[x, y], [x + w, y], [x + w, y + h], [x, y + h], [x, y]]],
});
const DAY = '2026-12-25';
let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase('usfs');
  db = await connect({ database: scratch.name });
  await db.query(
    `INSERT INTO land.state (code, name, geom) SELECT code, code, ST_Multi(ST_GeomFromGeoJSON(shape))
       FROM (VALUES ('MT', $1), ('ID', $2), ('SD', $3)) AS t (code, shape)`,
    [box(-115, 45, 5), box(-117, 45, 2), box(-110, 45, 5)].map((g) => JSON.stringify(g))
  );
});
test.after(async () => {
  if (db) await db.end();
  await scratch.drop();
});
test.beforeEach(() => db.query("DELETE FROM land.withdrawal; DELETE FROM land.withdrawal_case_rule WHERE agency = 'USFS'; DELETE FROM meta.sync_run"));
const rows = async (sql, args) => (await db.query(sql, args)).rows;

const wdl = (id, over = {}, geometry = box(-113, 46)) => ({
  type: 'Feature', geometry,
  properties: {
    withdrawalid: '{' + id + '}', casename: 'Withdrawal', region: '01', areatype: 'Withdrawal', areaname: id, actiondate: '1967-07-12T00:00:00Z',
    expirationdate: null, gis_acres: 100, comments: null, withdrawal_purpose: null, ...over,
  },
});
// Fills a copy up to its usual size, in every region. The filler lies in no covered state.
const FILLER = Array.from({ length: 3000 }, (_, i) => wdl('FILL-' + i, { region: '0' + ((i % 6) + 1) }, box(-90, 40)));
const copyOf = (list, filler = FILLER) => [...filler, ...list];

// Stands in for the Hub client: `fresh` and `old` are lists of records, or an error to throw.
function source({ fresh, old = new Error('no older copy'), oldDate = '2026-07-02T12:00:00' }) {
  const asked = [];
  const give = (features, date) => {
    if (features instanceof Error) throw features;
    return { features, date: new Date(date) };
  };
  return {
    asked,
    download: async (url, { where } = {}) => {
      asked.push(where);
      return where ? give(fresh, DAY + 'T12:00:00') : give(old, oldDate);
    },
  };
}
const sync = (options, over = {}) => syncUsfsWithdrawals(db, source(options), { date: DAY, ...over });
const stored = async () => Object.fromEntries(
  (await rows("SELECT * FROM land.withdrawal WHERE agency = 'USFS'")).map((r) => [r.case_number, r]));

test('good copy: kinds, effects, states and dates are stored', async () => {
  const seen = [];
  const r = await sync({ fresh: copyOf([
    wdl('A', { areaname: 'Camp', casename: 'PLO 4244', comments: 'Withdrawn from appropriation under the mining laws.' }),
    wdl('B', { areatype: 'Power Withdrawal', areaname: 'PSC 24', casename: 'psc 24' }),
    wdl('C', { areatype: 'Mineral Classification Withdrawal', areaname: 'COAL LAND' }),
    wdl('D', { areaname: 'Over the line' }, box(-115.03, 46, 0.04)),
    wdl('E', { areaname: 'Mostly in South Dakota' }, box(-110.01, 46, 0.05)),
    wdl('F', { areaname: 'South Dakota only' }, box(-107, 46)),
    wdl('G', { expirationdate: '2026-12-24T00:00:00Z' }),
    wdl('H', { expirationdate: '2026-12-25T00:00:00Z' }),
    wdl('I', { areatype: 'Power Withdrawal', areaname: 'PSR 1', expirationdate: '2001-01-01T00:00:00Z' }),
    wdl('J', { areaname: 'EXPIRED Natural Area' }),
  ]) }, { onProgress: (done, expected) => seen.push([done, expected]) });
  assert.deepEqual([r.status, r.read, r.new, r.closed], ['ok', 3010, undefined, 0]);
  assert.match(r.message, /^Copy of 2026-12-25\. 9 of 3,010 withdrawals touch a covered state\.$/);
  assert.deepEqual(seen.at(-1), [3010, 3010]);
  const s = await stored();
  assert.deepEqual(Object.keys(s).sort(), ['A', 'B', 'C', 'D', 'E', 'G', 'H', 'I', 'J']);
  assert.deepEqual(Object.values(s).map((w) => [w.case_number, w.disposition, w.effect]).sort(), [
    ['A', 'Authorized', 'closes'], ['B', 'Authorized', 'open'], ['C', 'Authorized', 'closes_nonmetallic'],
    ['D', 'Authorized', 'closes'], ['E', 'Authorized', 'closes'], ['G', 'Expired', 'closes'], ['H', 'Authorized', 'closes'],
    ['I', 'Expired', 'open'], ['J', 'Expired', 'closes'],
  ]);
  assert.deepEqual([s.A.geo_state, s.D.geo_state, s.E.geo_state], ['MT', 'ID', 'SD']);
  assert.deepEqual([s.A.case_name, s.B.case_name], ['Camp; PLO 4244', 'PSC 24']);
  assert.equal(s.G.last_action, 'Ordered 1967-07-12, expires 2026-12-24');
  assert.deepEqual([s.A.product_code, s.A.land_description, Number(s.A.acres)],
    ['USFS CLOSED BY ITS ORDER', 'Withdrawn from appropriation under the mining laws.', 100]);
});

test('every kind has a rule, and expired ones keep the effect of their kind', async () => {
  const code = require('node:fs').readFileSync(require.resolve('../src/sync/usfs-withdrawals'), 'utf8');
  const kinds = [...new Set([...code.matchAll(/'(USFS [A-Z ]+)'/g)].map((m) => m[1]))].sort();
  const rules = await rows("SELECT product_code, product_name, disposition, effect, reviewed, note FROM land.withdrawal_rule WHERE agency = 'USFS'");
  assert.deepEqual(rules.filter((r) => r.disposition === '*').map((r) => r.product_code).sort(), kinds);
  assert.ok(rules.every((r) => r.effect && r.product_name));
  const answered = (code) => rules.filter((r) => r.product_code === code).map((r) => [r.disposition, r.effect, r.reviewed]).sort();
  assert.deepEqual(answered('USFS STOCK DRIVEWAY'), [['*', 'open', true], ['Expired', 'open', true]]);
  assert.deepEqual(answered('USFS POWER PROJECT'), [['*', 'closes', true]]);
  assert.deepEqual(answered('USFS WATER RESERVE'), [['*', 'closes', true]]);
  assert.deepEqual(answered('USFS PHOSPHATE CLASSIFICATION'), [['*', 'closes_nonmetallic', true], ['Expired', 'closes_nonmetallic', true]]);
  assert.deepEqual(answered('USFS COAL CLASSIFICATION')[0], ['*', 'closes_nonmetallic', false], 'not asked, so still a draft');
  for (const rule of rules.filter((r) => r.disposition === '*' && r.effect !== 'closes')) {
    assert.ok(rule.note);
    assert.equal(rules.find((r) => r.product_code === rule.product_code && r.disposition === 'Expired').effect, rule.effect);
  }
});

test('second load: the same is unchanged, the missing is no longer current, BLM is not touched', async () => {
  await db.query(
    `INSERT INTO land.withdrawal (agency, case_number, product_code, disposition, first_seen, last_seen)
     VALUES ('BLM', 'A', '231201', 'Authorized', '2026-01-01', '2026-01-01')`
  );
  const blm = () => rows("SELECT * FROM land.withdrawal WHERE agency = 'BLM'");
  await db.query('SELECT land.apply_withdrawal_rules()');
  const before = await blm();
  const first = await sync({ fresh: copyOf([wdl('A'), wdl('B', { areaname: 'Big', gis_acres: 20000 }), wdl('C')]) });
  assert.equal(first.new, undefined);
  // The same ids in small letters, one without its shape, one gone, one new.
  const r = await sync({ fresh: copyOf([wdl('a', { areaname: 'A' }, null), wdl('c', { areaname: 'C' }), wdl('New')]) });
  assert.deepEqual([r.new, r.closed, r.noShape, r.status], [1, 1, 1, 'warning']);
  assert.match(r.message, /Large withdrawals no longer listed: Big\./);
  const s = await stored();
  assert.deepEqual([s.A.is_current, s.B.is_current, s.NEW.is_current], [true, false, true]);
  assert.ok(s.A.geom);
  assert.equal(s.A.geo_state, 'MT');
  assert.deepEqual(await blm(), before);
});

test('new ids for the same withdrawals are followed, with the decision on a single case', async () => {
  await sync({ fresh: copyOf([wdl('1', { areaname: 'Camp' }), wdl('2', { areaname: 'Twin' }), wdl('3', { areaname: 'Twin' })]) });
  await db.query("INSERT INTO land.withdrawal_case_rule (agency, case_number, effect) VALUES ('USFS', '1', 'open')");
  const r = await sync({ fresh: copyOf([wdl('X1', { areaname: 'CAMP', gis_acres: 100.4 }), wdl('X2', { areaname: 'Twin' }), wdl('X3', { areaname: 'Twin' })]) });
  assert.match(r.message, /gave 1 withdrawals a new id/);
  assert.deepEqual([r.new, r.closed], [2, 2]); // the twins cannot be told apart
  const s = await stored();
  assert.equal(s['1'], undefined);
  assert.equal(s.X1.effect, 'open');
});

test('a decision on a single withdrawal that cannot follow it to a new id is told', async () => {
  await sync({ fresh: copyOf([wdl('1', { areaname: 'PSC 24' }), wdl('2', { areaname: 'Twin' }), wdl('3', { areaname: 'Twin' })]) });
  await db.query("INSERT INTO land.withdrawal_case_rule (agency, case_number, effect) VALUES ('USFS', '1', 'closes'), ('USFS', '2', 'closes')");
  const r = await sync({ fresh: copyOf([wdl('X1', { areaname: 'PSC 24', gis_acres: 103 }), wdl('X2', { areaname: 'Twin' }), wdl('X3', { areaname: 'Twin' })]) });
  assert.equal(r.status, 'warning');
  assert.match(r.message, /no longer apply.*PSC 24, 100 acres \(closes, 1\); .*Twin, 100 acres \(closes, 2\)\. Move each/);
});

test('an incomplete copy changes nothing', async () => {
  await sync({ fresh: copyOf([wdl('A')]) });
  const cases = [
    [copyOf([wdl('A')], FILLER.slice(0, 2600)), /more than 10% fewer/],
    [copyOf([wdl('A')], FILLER.filter((f) => f.properties.region !== '05')), /stopped/],
    [copyOf([wdl('A')], FILLER.map((f) => (f.properties.region === '05' ? { ...f, properties: { ...f.properties, region: '08' } } : f))), /nothing for Forest Service region 05/],
    [copyOf([wdl('A'), wdl('a')]), /1 records repeat a withdrawal id or have none/],
    [copyOf([wdl('A'), { type: 'Feature', geometry: null, properties: { region: '01' } }]), /repeat a withdrawal id or have none/],
    [[], /no records/],
  ];
  for (const [fresh, message] of cases) await assert.rejects(sync({ fresh }), message);
  assert.deepEqual(Object.keys(await stored()), ['A']);
  assert.equal((await rows("SELECT 1 FROM meta.sync_run WHERE status = 'failed'")).length, cases.length);
});

test('a first load far below the known number is refused', async () => {
  await assert.rejects(sync({ fresh: copyOf([wdl('A')], FILLER.slice(0, 2000)) }), /only 2001 records, against 3017/);
});

test('without a fresh copy the older one is used and its date told, but never over a newer one', async () => {
  const slow = new Error('ArcGIS Hub was still preparing the copy after 10 minutes');
  const r = await sync({ fresh: slow, old: copyOf([wdl('A')]) });
  assert.equal(r.status, 'warning');
  assert.match(r.message, /older copy, of 2026-07-02: a fresh one could not be had \(ArcGIS Hub was still preparing/);
  assert.equal((await rows("SELECT last_seen::text AS d FROM land.withdrawal"))[0].d, '2026-07-02');
  assert.equal((await sync({ fresh: slow, old: copyOf([wdl('A')]) })).status, 'warning'); // the same copy again is fine
  await sync({ fresh: copyOf([wdl('A'), wdl('B')]) });
  await assert.rejects(sync({ fresh: slow, old: copyOf([wdl('A')]) }), /only other copy is of 2026-07-02, older than the stored one of 2026-12-25/);
  await assert.rejects(sync({ fresh: slow }), /older copy failed too: no older copy/);
  assert.equal((await stored()).B.is_current, true);
});

test('each day asks a new question, so that Hub does not hand out last week\'s copy', async () => {
  const s = source({ fresh: copyOf([wdl('A')]) });
  await syncUsfsWithdrawals(db, s, { date: '2026-12-25' });
  await syncUsfsWithdrawals(db, s, { date: '2027-01-01' });
  assert.equal(new Set(s.asked).size, 2);
});

test('an unknown type and a closing record without a shape are told', async () => {
  const r = await sync({ fresh: copyOf([wdl('A', { areatype: 'Moon Base Withdrawal' }), wdl('B', {}, null)]) });
  assert.match(r.message, /Types not seen before.*MOON BASE WITHDRAWAL/);
  assert.match(r.message, /1 that close land, or may close it, have no shape/);
  assert.equal((await stored()).A.effect, 'closes');
});

test('the BLM sync does not count Forest Service rows in its warnings', async () => {
  await sync({ fresh: copyOf([wdl('A', {}, null)]) });
  await db.query("UPDATE land.withdrawal SET mineral_segregation = 'Unheard of', product_code = 'none such'");
  const record = { OBJECTID: 1, CSE_NR: 'b1', CSE_TYPE_NR: '231201', CSE_DISP: 'Authorized', GEO_STATE: 'MT' };
  const r = await syncWithdrawals(db, {
    count: async () => 1,
    describeIds: async () => ({ idField: 'OBJECTID' }),
    readLayer: async (url, { onPage }) => {
      await onPage([{ properties: record, geometry: box(-113, 46) }]);
      return { expected: 1, read: 1, vanished: [] };
    },
  });
  assert.equal(r.status, 'ok');
  assert.equal((await stored()).A.is_current, true);
});
