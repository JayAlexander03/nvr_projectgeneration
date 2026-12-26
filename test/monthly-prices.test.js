// Monthly prices of the World Bank: the client, the Excel file, the sync and what stands on the page.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { connect } = require('../src/db');
const { createWorldBank } = require('../src/worldbank');
const { syncMonthlyPrices, readPriceFile } = require('../src/sync/monthly-prices');
const { readPrices, MARKET, MONTHLY } = require('../src/prices');
const { createScratchDatabase } = require('./helpers/scratch-database');

const NOW = '2026-12-26';
const LINK = 'https://thedocs.worldbank.org/en/doc/74e8be41ceb2-0050012026/related/CMO-Historical-Data-Monthly.xlsx';

function zipOf(files) {
  const parts = [];
  const list = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const packed = zlib.deflateRawSync(Buffer.from(text));
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(head, Buffer.from(name), packed);
    list.push(entry, Buffer.from(name));
    at += 30 + name.length + packed.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...parts, ...list, end]);
}

const COLUMNS = Object.values(MONTHLY).map((m) => [m.column, m.from]);
const monthsTo = (last, count) => Array.from({ length: count }, (_, i) => new Date(Date.UTC(+last.slice(0, 4), +last.slice(5) - count + i, 1)).toISOString().slice(0, 7));
// A file like the bank's: a hidden sheet in front, titles as shared text, '…' where there is no price. `cell(title, month)` gives a figure.
function fileOf({ last = '2026-11', count = 80, columns = COLUMNS, cell = () => 100, sheet = 'Monthly Prices' } = {}) {
  const shared = [];
  const letter = (i) => (i < 26 ? '' : 'A') + String.fromCharCode(65 + (i % 26));
  const text = (ref, s) => { shared.push(s); return '<c r="' + ref + '" s="4" t="s"><v>' + (shared.length - 1) + '</v></c>'; };
  const row = (n, cells) => '<row r="' + n + '" spans="1:9">' + cells + '</row>';
  const rows = [row(1, text('A1', 'World Bank Commodity Price Data (The Pink Sheet)')), '<row r="2" spans="1:9"/>',
    row(5, '<c r="A5" s="1"/>' + columns.map(([title], i) => text(letter(i + 1) + 5, title + (i % 2 ? ' **' : ' '))).join('')),
    row(6, columns.map(([, unit], i) => text(letter(i + 1) + 6, unit)).join('')),
    ...monthsTo(last, count).map((month, k) => row(7 + k, text('A' + (7 + k), month.replace('-', 'M')) + columns.map(([title], i) => {
      const value = cell(title, month);
      return typeof value === 'number' ? '<c r="' + letter(i + 1) + (7 + k) + '" s="2"><v>' + value + '</v></c>' : text(letter(i + 1) + (7 + k), value);
    }).join('')))];
  const main = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return zipOf({
    'xl/workbook.xml': '<workbook><sheets><sheet name="Mismatch Details" sheetId="22" state="hidden" r:id="rId1"/><sheet name="' + sheet + '" sheetId="24" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId12" Type="x" Target="theme.xml"/><Relationship Id="rId2" Type="x" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst ' + main + '>' + shared.map((s) => '<si><t xml:space="preserve">' + s.replace(/&/g, '&amp;') + '</t></si>').join('') + '</sst>',
    'xl/worksheets/sheet2.xml': '<worksheet ' + main + '><sheetData>' + rows.join('') + '</sheetData></worksheet>',
  });
}
const sync = (db, options, now = NOW) => syncMonthlyPrices({ monthlyPrices: async () => fileOf(options) })(db, null, { now });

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
test.beforeEach(() => db.query('TRUNCATE app.market_price, meta.sync_run CASCADE'));
const stored = async () => (await db.query('SELECT count(*)::int AS n, min(day)::text AS first, max(day)::text AS last FROM app.market_price')).rows[0];

test('the client follows only the link to the file on the site of the bank', async () => {
  const asked = [];
  const site = (page) => createWorldBank({ sleep: async () => {}, retries: 1, fetch: async (url, init) => {
    assert.equal(init.redirect, 'error');
    asked.push(url);
    return url.startsWith('https://www.worldbank.org/') ? new Response(page) : new Response('bytes');
  } });
  assert.equal((await site('<a href="' + LINK + '">').monthlyPrices()).toString(), 'bytes');
  assert.equal(asked.at(-1), LINK);
  await assert.rejects(site('<a href="https://example.org/en/doc/1/related/CMO-Historical-Data-Monthly.xlsx">').monthlyPrices(), /no link to the file/);
  assert.equal(asked.length, 3);
  const down = createWorldBank({ sleep: async () => {}, retries: 1, fetch: async () => new Response('', { status: 503 }) });
  await assert.rejects(down.monthlyPrices(), /World Bank: HTTP 503/);
});

test('the file is read by the names of its sheet and columns', () => {
  const { months, prices } = readPriceFile(fileOf({ cell: (title, month) => (title === 'Tin' && month === '2026-11' ? '…' : title === 'Lead' ? 1837.5 : 100) }));
  assert.deepEqual([months.length, months[0], months.at(-1)], [80, '2020-04-01', '2026-11-01']);
  assert.deepEqual([prices.get('Lead').unit, prices.get('Lead').values.get('2026-11-01')], ['($/mt)', 1837.5]);
  assert.equal(prices.get('Tin').values.has('2026-11-01'), false);
  assert.throws(() => readPriceFile(fileOf({ sheet: 'Prices' })), /no sheet called Monthly Prices/);
  assert.throws(() => readPriceFile(Buffer.from('<html>')), /not a zip/);
});

test('five years are kept, and a later file replaces them whole', async () => {
  const first = await sync(db, {});
  assert.deepEqual([first.status, first.new, first.message], ['ok', 13 * 60, '13 prices up to 2026-11.']);
  assert.deepEqual(await stored(), { n: 13 * 60, first: '2021-12-01', last: '2026-11-01' });
  const next = await sync(db, { last: '2026-12', count: 81, cell: (t, m) => (m === '2026-11' ? 101 : 100) }, '2027-01-06');
  assert.deepEqual([next.new, (await db.query('SELECT count(*)::int AS n FROM app.market_price WHERE value = 101')).rows[0].n], [13, 13]);
  assert.deepEqual(await stored(), { n: 13 * 60, first: '2022-01-01', last: '2026-12-01' });
});

test('a changed column keeps its earlier prices and is told; a file that cannot be right changes nothing', async () => {
  await sync(db, {});
  const without = COLUMNS.filter(([title]) => title !== 'Tin').map(([title, unit]) => [title, title === 'Lead' ? '($/lb)' : unit]);
  const r = await sync(db, { columns: without, cell: (t, m) => (t === 'Zinc' && m === '2026-11' ? 900 : t === 'Nickel' && m === '2026-10' ? 'n.a.' : 100) });
  assert.equal(r.status, 'warning');
  for (const words of [/Tin: the file no longer has a column Tin/, /Lead: its unit is now \(\$\/lb\)/, /Zinc: a price jumps/, /Nickel: a figure could not be read/]) assert.match(r.message, words);
  assert.equal((await stored()).n, 13 * 60);
  for (const [options, words] of [[{ last: '2026-10' }, /older than the one read before/], [{ last: '2027-03' }, /a month to come/], [{ columns: [['Cocoa', '($/kg)']] }, /none of its prices/]]) {
    await assert.rejects(sync(db, options), words);
  }
  assert.equal((await stored()).n, 13 * 60);
});

test('a mineral that lags is told, and a bad figure of long ago does no harm', async () => {
  const r = await sync(db, { cell: (t, m) => (t === 'Tin' && m === '2026-11' ? '…' : t === 'Copper' && m === '2020-05' ? '#VALUE!' : 100) });
  assert.deepEqual([r.status, r.new], ['warning', 13 * 60 - 1]);
  assert.match(r.message, /up to 2026-11\. Tin: the file has no price after 2026-10\.$/);
});

test('a month is compared with the same day of earlier months, and metals are given by the pound', async () => {
  await sync(db, { cell: (t, m) => (t === 'Copper' ? { '2026-11': 13109, '2026-10': 14508, '2026-08': 11000, '2026-05': 10000 }[m] ?? 12000 : 100) });
  const { market } = await readPrices(db, { ready: false, now: NOW });
  const cu = market.prices.find((p) => p.code === 'cu');
  assert.deepEqual([cu.every, cu.day, cu.old, cu.unit, cu.value.toFixed(3)], ['month', '2026-11-01', false, 'dollars per pound', '5.946']);
  assert.deepEqual(Object.entries(cu.changes).map(([k, c]) => [k, c.day, c.percent.toFixed(1)]), [['m1', '2026-10-01', '-9.6'], ['m3', '2026-08-01', '19.2'], ['m6', '2026-05-01', '31.1']]);
  assert.equal(market.prices.length, 13);
  assert.equal(market.prices.find((p) => p.code === 'p').value, 100);
  assert.equal((await readPrices(db, { ready: false, now: '2027-02-10' })).market.prices[0].old, true);
});

test('a daily price stands in place of the monthly one while it is not old', async () => {
  await sync(db, {});
  await db.query("INSERT INTO app.market_price VALUES ($1, '2026-12-24', 3600), ($2, '2026-09-01', 40)", [MARKET.au.series, MARKET.ag.series]);
  const { prices } = (await readPrices(db, { ready: true, now: NOW })).market;
  const of = (code) => prices.filter((p) => p.code === code).map((p) => [p.every, p.value]);
  assert.deepEqual([of('au'), of('ag')], [[['day', 3600]], [['month', 100]]]);
  // Both old: the later one.
  const later = (await readPrices(db, { ready: true, now: '2027-06-01' })).market.prices;
  assert.deepEqual(['au', 'ag'].map((code) => later.find((p) => p.code === code).every), ['day', 'month']);
});
