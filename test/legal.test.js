// Legal descriptions, and the county step against a scratch database. The Census Bureau is played by a stand-in.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { describe, aliquot, join, townshipOf, sectionOf } = require('../src/legal');
const { shortLegal } = require('../src/export');
const { syncCounties } = require('../src/sync/counties');
const { connect } = require('../src/db');
const { createScratchDatabase } = require('./helpers/scratch-database');

const ALL = ['NE', 'NW', 'SW', 'SE'].flatMap((q) => ['NE', 'NW', 'SW', 'SE'].map((s) => s + q));
const T = 'NV210260N0480E0';
const cell = (label, more = {}) => ({ plss: T, section: T + 'SN010', sectionLabel: '01', surveyed: true, sectionCells: 17, label, acres: 40, approximate: false, split: false, ...more });
const parts = (...cells) => describe(cells).legal.replace('Mount Diablo Meridian, T. 26 N., R. 48 E., sec. 1, ', '');

// The quarter-quarters a text names, worked out from the text alone.
function named(text) {
  const inside = (p, part) => part.match(/[NSEW]1\/2|[NS][EW]1\/4/g).reverse().reduce(({ cells, level }, piece) => {
    const at = piece.slice(0, -3);
    const sides = [...at];
    // A half leaves the other direction whole: the next piece is read at the same size in that direction.
    const grid = level;
    const next = { ...grid };
    for (const s of sides) {
      const axis = s === 'E' || s === 'W' ? 'x' : 'y';
      const [from, to] = grid[axis];
      const mid = (from + to) / 2;
      next[axis] = s === 'E' || s === 'N' ? [mid, to] : [from, mid];
    }
    return { cells, level: next };
  }, { cells: null, level: { x: [0, 4], y: [0, 4] } }).level;
  const found = [];
  for (const part of text) {
    const { x, y } = inside(null, part);
    for (let i = x[0]; i < x[1]; i += 1) for (let j = y[0]; j < y[1]; j += 1) found.push((j % 2 ? 'N' : 'S') + (i % 2 ? 'E' : 'W') + (j >= 2 ? 'N' : 'S') + (i >= 2 ? 'E' : 'W'));
  }
  return found.sort();
}

test('whole quarter-quarters are joined, and every one of the 65,535 ways names just its own ground', () => {
  assert.deepEqual(join(['NENE', 'NWNE', 'SENE', 'SWNE']), ['NE1/4']);
  assert.deepEqual(join(ALL.filter((c) => c.endsWith('NE') || c.endsWith('NW'))), ['N1/2']);
  assert.deepEqual(join(['SENE', 'SWNE', 'SENW', 'SWNW']), ['S1/2N1/2']);
  assert.deepEqual(join(['SENE', 'SWNE', 'SESW']), ['S1/2NE1/4', 'SE1/4SW1/4']);
  for (let set = 1; set < 65536; set += 1) {
    const cells = ALL.filter((c, i) => set & (1 << i));
    assert.deepEqual(named(join(cells)), [...cells].sort(), cells.join(' '));
  }
});

test('parts are written as BLM writes them, and doubt is said', () => {
  assert.equal(aliquot('SENW'), 'SE1/4NW1/4');
  assert.equal(aliquot('N2NWSW'), 'N1/2NW1/4SW1/4');
  assert.equal(aliquot('Part 3'), null);
  assert.equal(parts(cell('Lot 10'), cell('Lot 2'), cell('Lot 1'), cell('SENE'), cell('SWNE')), 'lots 1, 2 and 10, S1/2NE1/4');
  assert.equal(parts(cell('L3')), 'lot 3');
  assert.equal(parts(cell('NWSW (01)')), 'part of NW1/4SW1/4 (piece 01 of BLM)');
  // Two lots 1 of one section: old lots of California are numbered in each quarter.
  assert.equal(parts(cell('Lot 1 (01)', { acres: 80, quarter: 'NE' }), cell('Lot 1 (02)', { acres: 80, quarter: 'NW' })), 'lot 1 in the NE1/4 (01 in the data of BLM), lot 1 in the NW1/4 (02 in the data of BLM)');
  // A label that does not fit the cell is never written as that part, nor joined.
  assert.equal(parts(cell('NENE', { acres: 80 }), cell('NWNE')), 'NW1/4NE1/4, NE1/4NE1/4 by the label of BLM only (the cell covers 80 acres: see the outline)');
  assert.match(parts(cell('NENE', { outside: true })), /^NE1\/4NE1\/4 by the label of BLM only \(the cell covers 40 acres, some or all in another section/);
  assert.match(parts(cell('NENE', { scattered: true })), /by the label of BLM only/);
  assert.match(parts(cell('Lot 2', { outside: true })), /^lot 2 by the label of BLM only/);
  // Well short of 40 acres, or shared with another cell of that name: part of it only, and never joined.
  assert.equal(parts(cell('NENE', { acres: 12 }), cell('NWNE')), 'NW1/4NE1/4, part of NE1/4NE1/4');
  assert.equal(parts(cell('NENE', { split: true }), cell('NWNE')), 'NW1/4NE1/4, part of NE1/4NE1/4');
  assert.equal(parts(cell('NENE', { approximate: true }), cell('NWNE', { approximate: true }), cell('SENE')), 'SE1/4NE1/4, approximately N1/2NE1/4');
  assert.equal(parts(cell('Part 7', { approximate: true, acres: 12.34 }), cell('SENE')), 'SE1/4NE1/4, about 12 acres without a description, see the outline');
  // All of a section only when it has no other cell.
  assert.equal(parts(...ALL.map((l) => cell(l))), 'N1/2, S1/2');
  assert.equal(parts(...ALL.map((l) => cell(l, { sectionCells: 16 }))), 'all');
  assert.equal(parts(...ALL.map((l) => cell(l, { sectionCells: 16, approximate: true }))), 'approximately N1/2 and S1/2');
  assert.equal(parts(...ALL.map((l) => cell(l, { sectionCells: 16, outside: l === 'NENE' }))).startsWith('all'), false);
  // A short section of 16 quarter-quarters: each is whole, though under 30 acres.
  assert.equal(parts(...['NENE', 'NWNE', 'SENE', 'SWNE'].map((l) => cell(l, { acres: 26, regular: true }))), 'NE1/4');
  // The surveyed piece of a section is not all of it.
  const piece = ['NENE', 'NWNE', 'SENE', 'SWNE'].map((l) => cell(l, { sectionCells: 4, shared: true }));
  assert.match(describe(piece).legal, /sec\. 1 \(one of several pieces BLM has of it\), NE1\/4$/);
});

test('townships and sections are read from the ids of BLM', () => {
  assert.equal(townshipOf('WY060280N1172W0'), 'T. 28 N., R. 117 1/2 W.');
  assert.equal(townshipOf('OR330352S0323E0'), 'T. 35 1/2 S., R. 32 3/4 E.');
  assert.match(townshipOf('CO230340N0030WA'), /^T\. 34 N\., R\. 3 W\. \(CO230340N0030WA of BLM\)$/);
  assert.match(townshipOf('CA210210N0720E0'), /^T\. 21 N\., R\. 7 1\/2 E\. \(CA210210N0720E0 of BLM, a wrong number/);
  assert.match(townshipOf('NV210010S033AEA'), /^T\. 1 S\., R\. 33A E\. \(NV/);
  const section = (part, label, surveyed = true) => sectionOf(T + part, T, label, surveyed);
  assert.equal(section('SN010', '01'), 'sec. 1');
  assert.equal(section('UP310', 'UP31', false), 'sec. 31 (not surveyed)');
  assert.equal(section('PB370', 'PB 37', false), 'protraction block 37 (not surveyed)');
  assert.equal(section('SN31A', '31'), 'sec. 31 (SN31A of BLM)');
  assert.equal(section('SN230', '22'), 'sec. 23 (labelled 22 by BLM: check the plat)');
  assert.equal(section('SN370', '37'), 'sec. 37');
  assert.equal(section('UN000', 'UN00', false), 'division UN000 of BLM (not surveyed)');
  assert.equal(section(':2537601', null), 'division 2537601 of BLM');
});

test('several townships and meridians: each named once, in order', () => {
  const other = { plss: 'NV270260N0480E0', section: 'NV270260N0480E0SN100', sectionLabel: '10' };
  const d = describe([cell('SESE', other), cell('NENE', { section: T + 'SN100', sectionLabel: '10' }), cell('SWSW', { section: T + 'SN020', sectionLabel: '02' })]);
  assert.equal(d.legal, 'Mount Diablo Meridian, T. 26 N., R. 48 E., sec. 2, SW1/4SW1/4; sec. 10, NE1/4NE1/4; San Bernardino Meridian, T. 26 N., R. 48 E., sec. 10, SE1/4SE1/4');
  assert.equal(d.meridian, 'Mount Diablo Meridian; San Bernardino Meridian');
  assert.equal(d.sections.length, 3);
  const bare = describe([cell('Part 1', { section: T, sectionLabel: null, surveyed: false, approximate: true })]);
  assert.equal(bare.legal, 'Mount Diablo Meridian, T. 26 N., R. 48 E., not divided into sections, about 40 acres without a description, see the outline');
});

test('a field of a Shapefile always says where the ground is, and how much is left out', () => {
  const one = (n, size = 10) => ({ text: 'T. 1 N., R. 1 E., sec. ' + n + ', ' + 'x'.repeat(size), short: 'T. 1 N., R. 1 E., sec. ' + n });
  assert.equal(shortLegal({ sections: [one(1, 300), one(2)] }), 'T. 1 N., R. 1 E., sec. 1, parts: see the cells; T. 1 N., R. 1 E., sec. 2, xxxxxxxxxx');
  const many = shortLegal({ sections: Array.from({ length: 30 }, (_, i) => one(i + 1)) });
  assert.match(many, /^T\. 1 N\., R\. 1 E\., sec\. 1, .*; and \d+ more, see the GeoJSON or KML$/);
  assert.ok(Buffer.byteLength(many) <= 254);
});

test('the counties are read whole or not at all', async (t) => {
  const scratch = await createScratchDatabase('counties');
  const db = await connect({ database: scratch.name });
  t.after(async () => { await db.end(); await scratch.drop(); });
  await db.query("UPDATE meta.setting SET value = 'NV,UT' WHERE key = 'states'");
  const square = (x) => ({ type: 'Polygon', coordinates: [[[x, 39], [x + 1, 39], [x + 1, 40], [x, 40], [x, 39]]] });
  const feature = (GEOID, STATE, NAME, x) => ({ properties: { GEOID, STATE, NAME }, geometry: square(x) });
  let features = [feature('32023', '32', 'Nye County', -117), feature('49027', '49', 'Millard County', -113)];
  let expected = 2;
  const asked = [];
  const arcgis = { readLayer: async (url, { where, onPage }) => { asked.push(url + ' ' + where); await onPage(features); return { expected, read: features.length, vanished: [] }; } };
  const names = async () => (await db.query('SELECT name, state FROM land.county ORDER BY geoid')).rows.map((r) => r.name + ', ' + r.state);
  await syncCounties(1)(db, arcgis);
  assert.match(asked[0], /tigerweb.*MapServer\/1 STATE IN \('32','49'\)$/);
  assert.deepEqual(await names(), ['Nye County, NV', 'Millard County, UT']);
  features = features.slice(0, 1);
  await assert.rejects(syncCounties(1)(db, arcgis), /read 1 of 2, too few in UT/);
  expected = 1;
  await assert.rejects(syncCounties(1)(db, arcgis), /too few in UT/);
  assert.equal((await names()).length, 2);
});
