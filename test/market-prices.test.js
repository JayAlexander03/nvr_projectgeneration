// Daily metal prices: the client of the Central Bank of Chile, the sync, the comparisons and when they are read.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { connect } = require('../src/db');
const { createCentralBank, readToken } = require('../src/bcentral');
const { syncMarketPrices } = require('../src/sync/market-prices');
const { readPrices, MARKET } = require('../src/prices');
const { STEPS } = require('../src/sync/steps');
const { startDue } = require('../src/weekly-start');
const { createScratchDatabase } = require('./helpers/scratch-database');

const TOKEN = 'made-up-token';
const NOW = '2026-12-26';
const CU = MARKET.cu.series;
const dayFrom = (day, by) => new Date(Date.parse(day) + by * 86400000).toISOString().slice(0, 10);
const chilean = (day) => day.split('-').reverse().join('-');
const obs = (prices) => Object.entries(prices).map(([day, value]) => ({ indexDateString: chilean(day), value: String(value), statusCode: value === 'NaN' ? 'ND' : 'OK' }));
const reply = (series, list) => ({ Codigo: 0, Descripcion: 'Success', Series: { descripEsp: null, descripIng: null, seriesId: series, Obs: list }, SeriesInfos: [] });

// A bank that gives each series the prices of `book`, from the first day asked for.
function bankOf(book, { token = TOKEN, answer } = {}) {
  const asked = [];
  const client = createCentralBank({
    token, sleep: async () => {}, retries: 1,
    fetch: async (url, init) => {
      assert.equal(init.redirect, 'error');
      const q = new URL(url).searchParams;
      asked.push(Object.fromEntries(q));
      if (answer) return answer(url);
      const series = q.get('timeseries');
      return new Response(JSON.stringify(reply(series, obs(Object.fromEntries(Object.entries(book[series] ?? {}).filter(([day]) => day >= q.get('firstdate')))))));
    },
  });
  return { ...client, asked };
}
const everyDay = (value, from = '2025-06-01', to = '2026-12-24') => {
  const prices = {};
  for (let day = from; day <= to; day = dayFrom(day, 1)) prices[day] = value;
  return prices;
};
const book = (over = {}) => Object.fromEntries(Object.values(MARKET).map((m) => [m.series, over[m.series] ?? everyDay(10)]));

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

test('the client reads days and leaves out those without a price', async () => {
  const bank = bankOf({ [CU]: { '2026-12-24': 5.393, '2026-12-23': 5.4, '2026-12-25': 'NaN' } });
  assert.deepEqual(await bank.prices(CU, '2026-12-01'), [{ day: '2026-12-23', value: 5.4 }, { day: '2026-12-24', value: 5.393 }]);
  assert.deepEqual(bank.asked, [{ token: TOKEN, function: 'GetSeries', timeseries: CU, firstdate: '2026-12-01' }]);
});

test('no error of the client holds the token', async () => {
  const cases = [
    [() => { throw Object.assign(new TypeError('fetch failed for https://x?token=' + TOKEN), { cause: { code: 'ECONNRESET', message: TOKEN } }); }, /no answer \(ECONNRESET\)/],
    [() => { throw new TypeError('bad address ?token=' + TOKEN); }, /no answer \(TypeError\)/],
    [() => new Response('<html>' + TOKEN, { status: 200 }), /not understood/],
    [() => new Response(TOKEN, { status: 404 }), /HTTP 404/],
    [() => new Response(JSON.stringify({ Codigo: -5, Descripcion: 'Invalid username or password ' + TOKEN, Series: { Obs: null } })), /does not accept the token/],
    [() => new Response(JSON.stringify({ Codigo: -50, Descripcion: TOKEN })), /code -50/],
    [() => new Response(JSON.stringify(reply('F000.OTHER', []))), /not of the series/],
    [() => new Response(JSON.stringify(reply(CU, [{ indexDateString: '24-12-2026', value: '1,5', statusCode: 'OK' }]))), /could not be read/],
  ];
  for (const [answer, expected] of cases) {
    await assert.rejects(bankOf({}, { answer }).prices(CU, '2026-12-01'), (err) => {
      assert.match(err.message, expected);
      assert.ok(!(err.message + err.stack + JSON.stringify(err)).includes(TOKEN));
      return true;
    });
  }
  await assert.rejects(bankOf({}, { token: null }).prices(CU, '2026-12-01'), /no token is set/);
});

test('the token is read from the file, which goes before the environment', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'nvr-')), '.env');
  assert.equal(readToken({ file, env: {} }), null);
  assert.equal(readToken({ file, env: { BCCH_TOKEN: 'old' } }), 'old');
  fs.writeFileSync(file, 'BCCH_TOKEN= new \n');
  assert.equal(readToken({ file, env: { BCCH_TOKEN: 'old' } }), 'new');
  fs.writeFileSync(file, 'BCCH_TOKEN=\n');
  assert.equal(readToken({ file, env: { BCCH_TOKEN: 'old' } }), null);
  fs.rmSync(path.dirname(file), { recursive: true });
});

test('the first sync reads five years, later ones the last weeks, and a price put right replaces the old one', async () => {
  const first = bankOf(book());
  const r = await syncMarketPrices(first)(db, null, { now: NOW });
  assert.deepEqual([r.status, r.read, r.new], ['ok', 4 * 572, 4 * 572]);
  assert.ok(first.asked.every((q) => q.firstdate === '2021-12-27'));
  const second = bankOf(book({ [CU]: { ...everyDay(10), '2026-12-20': 11, '2026-12-28': 12 } })); // two days ahead of today
  const again = await syncMarketPrices(second)(db, null, { now: NOW });
  assert.deepEqual([again.status, again.new], ['ok', 1]);
  assert.ok(second.asked.every((q) => q.firstdate === '2026-10-25'));
  const kept = (await db.query('SELECT count(*)::int AS n, min(day)::text AS first, max(value) FILTER (WHERE day = $2) AS fixed FROM app.market_price WHERE series = $1', [CU, '2026-12-20'])).rows[0];
  assert.deepEqual(kept, { n: 573, first: '2025-06-01', fixed: 11 });
});

test('an answer that cannot be right leaves the stored prices of that metal and says so', async () => {
  await syncMarketPrices(bankOf(book()))(db, null, { now: NOW });
  const wrong = [{ ...everyDay(10), '2026-12-24': 12000 }, { '2026-12-24': 10 }, {}, { '2026-12-01': 10 }, { '2027-03-01': 10 }, { ...everyDay(10), '2026-12-10': 100 }];
  for (const prices of wrong) {
    const r = await syncMarketPrices(bankOf(book({ [CU]: prices })))(db, null, { now: NOW });
    assert.equal(r.status, 'warning');
    assert.match(r.message, /Copper: .*The prices up to 2026-12-24 are kept/);
    assert.equal((await db.query('SELECT count(*)::int AS n FROM app.market_price WHERE series = $1 AND value = 10', [CU])).rows[0].n, 572);
  }
});

test('a metal the bank no longer updates, or a history that came short, is noticed', async () => {
  const first = await syncMarketPrices(bankOf(book({ [CU]: everyDay(10, '2026-12-20'), [MARKET.li.series]: everyDay(10, '2025-06-01', '2026-11-20') })))(db, null, { now: NOW });
  assert.equal(first.status, 'warning');
  assert.match(first.message, /Lithium: the bank has given no newer price than that of 2026-11-20/);
  const { market } = await readPrices(db, { ready: true, now: NOW });
  assert.deepEqual(market.prices.map((p) => [p.code, p.old]), [['au', false], ['ag', false], ['cu', false], ['li', true]]);
  assert.match(market.daily.partial, /Lithium/);
  assert.equal(market.daily.problem, null);
  // Copper came with five days: its history is asked for again, the others only for the last weeks.
  const again = bankOf(book());
  await syncMarketPrices(again)(db, null, { now: NOW });
  assert.deepEqual(again.asked.map((q) => q.firstdate), ['2026-10-25', '2026-10-25', '2021-12-27', '2026-09-21']);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM app.market_price WHERE series = $1', [CU])).rows[0].n, 572);
});

test('a bank that does not answer is asked once, not for each metal', async () => {
  const down = bankOf({}, { answer: () => { throw new DOMException('timed out', 'TimeoutError'); } });
  await assert.rejects(syncMarketPrices(down)(db, null, { now: NOW }), /no answer \(TimeoutError\)/);
  assert.equal(down.asked.length, 2); // one retry
});

test('a refused token fails the step, keeps the prices and is told on the page', async () => {
  await syncMarketPrices(bankOf(book()))(db, null, { now: NOW });
  const refusing = bankOf({}, { answer: () => new Response(JSON.stringify({ Codigo: -5, Series: {} })) });
  await assert.rejects(syncMarketPrices(refusing)(db, null, { now: NOW }), /renew it/);
  assert.equal(refusing.asked.length, 1);
  const { market } = await readPrices(db, { ready: true, now: NOW });
  assert.equal(market.prices.length, 4);
  assert.match(market.daily.problem, /renew it/);
});

test('each price is compared with the last one on or before the day asked for', async () => {
  await syncMarketPrices(bankOf(book({
    [CU]: { '2026-06-24': 4, '2026-09-23': 8, '2026-11-24': 5, '2026-12-09': 5.5, '2026-12-13': 5.5, '2026-12-18': 4.9, '2026-12-24': 5 },
    // A new series: nothing to compare with six months back, and one price too old to stand for its day.
    [MARKET.li.series]: { '2026-11-01': 20, '2026-12-22': 15 },
  })))(db, null, { now: NOW });
  const { market } = await readPrices(db, { ready: true, now: NOW });
  const cu = market.prices.find((p) => p.code === 'cu');
  assert.deepEqual([cu.day, cu.value, cu.line.length], ['2026-12-24', 5, 7]);
  const at = (key) => [cu.changes[key].day, Math.round(cu.changes[key].percent * 10) / 10];
  assert.deepEqual(['w1', 'w2', 'm1', 'm3', 'm6'].map(at), [['2026-12-13', -9.1], ['2026-12-09', -9.1], ['2026-11-24', 0], ['2026-09-23', -37.5], ['2026-06-24', 25]]);
  assert.deepEqual(market.prices.find((p) => p.code === 'li').changes, {});
  assert.deepEqual([market.daily.ready, market.daily.problem, market.ground], [true, null, null]);
});

test('prices are read twice a day while the app is open, not again at once after a failure, and never without a token', async (t) => {
  const step = STEPS['market-prices'];
  const { ready } = step;
  t.after(() => { step.ready = ready; });
  const started = [];
  const settingsAt = new Date(0);
  const sync = { running: false, start: (steps) => { started.push(...steps); return true; } };
  step.ready = () => false;
  for (const { source } of Object.values(STEPS)) if (source !== 'bcch_prices') await db.query("INSERT INTO meta.sync_run (source_code, status, started_at, finished_at) VALUES ($1, 'ok', now() - interval '1 hour', clock_timestamp() - interval '1 hour')", [source]);
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), false);
  step.ready = () => true;
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), true);
  assert.deepEqual(started, ['market-prices']); // nothing of the weekly sync, which is not due
  const run = (status, ago) => db.query("INSERT INTO meta.sync_run (source_code, status, started_at, finished_at) VALUES ('bcch_prices', $1, now() - $2::interval, now() - $2::interval)", [status, ago]);
  await run('failed', '1 hour');
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), false);
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt: new Date(Date.now() - 1800000) }), true); // the token was put right since
  await db.query("UPDATE meta.sync_run SET started_at = now() - interval '7 hours'");
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), true);
  await run('ok', '11 hours');
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), false);
  await db.query("UPDATE meta.sync_run SET finished_at = now() - interval '13 hours', started_at = now() - interval '13 hours'");
  assert.equal(await startDue({ db, log: () => {}, sync: { ...sync, running: true }, settingsAt }), false);
  assert.equal(await startDue({ db, sync, log: () => {}, settingsAt }), true);
});
