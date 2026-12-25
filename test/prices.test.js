// The ScienceBase client, the price file and what the page is given.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { connect } = require('../src/db');
const { createScienceBase } = require('../src/sciencebase');
const { syncPrices, readPrices: readFile, readValue } = require('../src/sync/prices');
const { readPrices, changedSeries } = require('../src/prices');
const { createScratchDatabase } = require('./helpers/scratch-database');

const HEAD = 'MCS chapter,Section,Commodity,Country,Statistics,Statistics_detail,Unit,Year,Value,Notes,Is critical mineral 2025,Other notes\r\n';
const quote = (v) => '"' + String(v).replaceAll('"', '""') + '"';
const line = (chapter, series, unit, year, value, note = '', statistic = 'Price') => [chapter, 'Salient', chapter, 'United States', statistic, series, unit, year, value, note, 'No', ''].map(quote).join(',') + '\r\n';
// Enough other rows to pass for the real file.
const FILLER = Array.from({ length: 400 }, (_, i) => line('FILLER', 'Price ' + i, 'dollars', 2025, i)).join('');
// Written as the USGS writes it: Windows text, with an en dash that is one byte.
const windows = (text) => Buffer.from([...text].map((c) => (c === '–' ? 0x96 : c.charCodeAt(0))));
const csv = (rows) => windows(HEAD + rows + FILLER);

const GOLD = line('GOLD', 'Price, dollars per troy ounce', 'dollars per troy ounce', 2024, '2,388', 'Average. The figure of 2025 was estimated.') +
  line('GOLD', 'Price, dollars per troy ounce', 'dollars per troy ounce', 2025, '3,300', 'Estimated. Average.');
const REST = line('LEAD', 'Price, average, North American, cents per pound', 'cents per pound', 2025, '106', 'Estimated.') +
  line('ZEOLITES (NATURAL)', 'Price, range of value, dollars per metric ton', 'dollars per metric ton', 2025, '50–300') +
  line('MERCURY', 'Price, average unit value of imports, dollars per kilogram', 'dollars per kilogram', 2024, '50') +
  line('MERCURY', 'Price, average unit value of imports, dollars per kilogram', 'dollars per kilogram', 2025, 'NA') +
  line('GOLD', 'Production', 'metric tons', 2025, '160', '', 'Production');

const ID = '696a75d5d4be0228872d3bf8';
const OLDER = '677eaf95d34e760b392c4970';
const HOME = 'https://www.sciencebase.gov/catalog/';
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');

function site(bytes, { year = 2026, file = {}, sent = bytes } = {}) {
  const asked = [];
  const answer = (body) => new Response(Buffer.isBuffer(body) ? body : JSON.stringify(body));
  const client = createScienceBase({
    sleep: async () => {}, retries: 1,
    fetch: async (url, init) => {
      asked.push(url);
      assert.equal(init.redirect, 'error');
      if (url.includes('/items?')) return answer({ items: [{ id: OLDER, title: 'U.S. Geological Survey Mineral Commodity Summaries 2025 Data Release (ver. 2.0)' }, { id: ID, title: 'Mineral Commodity Summaries ' + year + ' Data Release' }, { id: 'x', title: 'Mineral Commodity Summaries 2099 Data Release' }] });
      if (url.includes('/item/' + ID)) return answer({ title: 'MCS', files: [{ name: 'other.csv' }, { name: 'MCS' + year + '_Commodities_Data.csv', url: HOME + 'file/get/' + ID + '?f=1', checksum: { type: 'MD5', value: md5(bytes) }, dateUploaded: '2026-02-06T17:47:24Z', ...file }] });
      return answer(sent);
    },
  });
  return { ...client, asked };
}

let scratch;
let db;
test.before(async () => {
  scratch = await createScratchDatabase();
  db = await connect({ database: scratch.name });
});
test.after(async () => {
  await db?.end();
  await scratch?.drop();
});

test('figures, ranges and words in the price column', () => {
  assert.deepEqual(readValue('1,801'), { value: 1801, low: null, high: null });
  assert.deepEqual(readValue('25.23'), { value: 25.23, low: null, high: null });
  assert.deepEqual(readValue('500–12,000'), { value: null, low: 500, high: 12000 });
  for (const word of ['NA', 'W', 'Variable, depending on size', '', '>5', '1,80']) assert.equal(readValue(word).value, null, word);
});

test('a changed layout, or a file with few prices, is refused', () => {
  assert.throws(() => readFile(Buffer.from('a,b\r\n1,2\r\n')), /columns of the USGS price file have changed/);
  assert.throws(() => readFile(windows(HEAD + GOLD)), /Only 2 prices/);
});

test('the newest release is loaded once, and again only when its file changes', async () => {
  assert.deepEqual((await readPrices(db)).release, null);
  const first = site(csv(GOLD + REST));
  const r = await syncPrices(first)(db);
  assert.equal(r.status, 'warning', 'the made-up file lacks most series');
  assert.match(r.message, /no longer finds in this release .*cu, U\.S\. producer/);
  assert.equal(r.read, 406);
  assert.ok(first.asked.every((url) => url.startsWith(HOME)));
  const { release, minerals } = await readPrices(db);
  assert.equal(release.year, 2026);
  const of = (code) => minerals.find((m) => m.code === code);
  assert.deepEqual(of('au').series[0].years.map((y) => [y.year, y.value, y.estimated]), [[2024, 2388, false], [2025, 3300, true]]);
  assert.deepEqual([of('pb').series[0].unit, of('pb').series[0].years[0].value], ['dollars per pound', 1.06], 'cents are given in dollars');
  assert.deepEqual([of('zeolites').series[0].years[0].low, of('zeolites').series[0].years[0].high], [50, 300]);
  assert.equal(of('hg').series[0].years[1].shown, 'NA');
  assert.deepEqual([of('u').series, of('u').note], [[], 'The USGS gives no price of uranium.']);

  const again = site(csv(GOLD + REST));
  assert.match((await syncPrices(again)(db)).message, /not changed/);
  assert.equal(again.asked.length, 2, 'the file is not fetched again');

  await syncPrices(site(csv(GOLD.replace('3,300', '3,400') + REST)))(db);
  assert.equal((await readPrices(db)).minerals.find((m) => m.code === 'au').series[0].years[1].value, 3400);
});

test('a reworded series or another unit is reported and never shown wrongly', async () => {
  const chrome = (unit) => line('CHROMIUM', 'Price: Ferrochromium (chromium content), ' + unit, unit, 2025, '3.5', 'Estimated. -- Source: a trade paper. -- Excludes others.');
  const read = async () => (await readPrices(db)).minerals.find((m) => m.code === 'cr').series[0];
  await syncPrices(site(csv(GOLD.replaceAll('troy ounce', 'ounce') + REST + chrome('dollars per kilogram'))))(db);
  const gold = (await readPrices(db)).minerals.find((m) => m.code === 'au');
  assert.deepEqual([gold.series, gold.note], [[], 'Not found in this release of the USGS: Gold.']);
  assert.equal((await read()).unit, 'dollars per kilogram');
  const rows = (await db.query('SELECT * FROM app.price')).rows;
  assert.deepEqual(changedSeries(rows).units, ['cr, Ferrochromium (dollars per kilogram)']);
  assert.ok(changedSeries(rows).lost.includes('au, Gold'));

  await syncPrices(site(csv(GOLD.replace('3,300', '3,400') + REST + chrome('dollars per pound'))))(db);
  assert.equal((await read()).unit, 'dollars per pound of chromium');
  assert.match((await read()).title, /dollars per pound\. Source: a trade paper\. Excludes others\.$/);
});

test('nothing is replaced when the release cannot be trusted', async () => {
  const good = csv(GOLD + REST);
  const cases = [
    [site(good, { sent: Buffer.from('half') }), /did not arrive whole/],
    [site(good, { file: { url: 'https://example.com/f.csv' } }), /not allowed/],
    [site(good, { file: { name: 'prices.zip' } }), /may have changed its layout/],
    [site(good, { file: { checksum: null } }), /no checksum/],
    [site(Buffer.from('a,b\r\n')), /columns of the USGS price file/],
  ];
  for (const [client, reason] of cases) await assert.rejects(syncPrices(client)(db), reason);
  assert.equal((await readPrices(db)).minerals.find((m) => m.code === 'au').series[0].years[1].value, 3400);
});
