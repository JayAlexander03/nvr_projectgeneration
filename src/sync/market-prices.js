// Prices closer to the day, from the Central Bank of Chile. No score reads them.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, today } = require('./run');
const { MARKET, OLD_DAYS } = require('../prices');
const { createCentralBank, readToken } = require('../bcentral');

const YEARS = 5; // read until there is a year of prices
const ENOUGH_DAYS = 365;
const AGAIN_DAYS = 60; // read again each time, since the bank can correct a price
const AHEAD_DAYS = 10; // it dates some prices to its next working day
const JUMP = 4; // a price this many times the one before is another unit, not the market

const say = (n) => Number(n).toLocaleString('en-US');
const shift = (day, days) => new Date(Date.parse(day) + days * 86400000).toISOString().slice(0, 10);

const syncMarketPrices = (client) => async (db, _arcgis, { now = today() } = {}) => {
  // No other sync can run meanwhile, so a bank that hangs is given up soon.
  const bank = client ?? createCentralBank({ token: readToken(), timeoutMs: 20000, retries: 1 });
  if (!client && !readToken()) throw new Error('No token for the Central Bank of Chile is set. How to get one is in docs/setup.md, "Daily metal prices".');
  return recordSync(db, 'bcch_prices', async (source, runId, { finish }) => {
    const kept = new Map((await db.query(`SELECT DISTINCT ON (series) series, day::text, value, (min(day) OVER (PARTITION BY series))::text AS first FROM app.market_price ORDER BY series, day DESC`)).rows.map((r) => [r.series, r]));
    const read = [];
    const problems = [];
    for (const { series, name } of Object.values(MARKET)) {
      const last = kept.get(series);
      const from = last && last.first <= shift(last.day, -ENOUGH_DAYS) ? shift(last.day, -AGAIN_DAYS) : shift(now, -365 * YEARS);
      try {
        const prices = await bank.prices(series, from);
        if (prices.length === 0) throw new Error('no price since ' + from);
        if (prices[0].day < from || prices.at(-1).day > shift(now, AHEAD_DAYS)) throw new Error('its dates are not those asked for');
        // A few days earlier can be a date put right; more is an answer cut short.
        if (last && prices.at(-1).day < shift(last.day, -AHEAD_DAYS)) throw new Error('its newest price is older than the one stored');
        const stored = (await db.query('SELECT count(*)::int AS n FROM app.market_price WHERE series = $1 AND day >= $2', [series, from])).rows[0].n;
        if (prices.length < stored / 2) throw new Error('the answer is much shorter than what is stored');
        const jumps = (a, b) => Math.max(a / b, b / a) >= JUMP;
        if (prices.some((p, i) => i > 0 && jumps(p.value, prices[i - 1].value)) || (last && jumps(prices.at(-1).value, last.value))) throw new Error('a price jumps too far to be believed');
        read.push({ series, from, prices });
        if (prices.at(-1).day < shift(now, -OLD_DAYS)) problems.push(name + ': the bank has given no newer price than that of ' + prices.at(-1).day + '.');
      } catch (err) {
        if (err.refused || (err.silent && read.length === 0)) throw err;
        problems.push(name + ': ' + err.message.replace(/^Central Bank of Chile: /, '') + '. ' + (last ? 'The prices up to ' + last.day + ' are kept.' : '') + (err.silent ? ' The metals after it were not asked for.' : ''));
        if (err.silent) break; // it would keep each of the others waiting too
      }
    }
    if (read.length === 0) throw new Error('No price could be read. ' + problems.join(' '));
    return inTransaction(db, async () => {
      let added = 0;
      for (const { series, from, prices } of read) {
        await db.query('DELETE FROM app.market_price WHERE series = $1 AND day >= $2', [series, from]);
        await db.query('INSERT INTO app.market_price (series, day, value) SELECT $1, x.day, x.value FROM jsonb_to_recordset($2::jsonb) AS x (day date, value float8)', [series, JSON.stringify(prices)]);
        const last = kept.get(series)?.day ?? '';
        added += prices.filter((p) => p.day > last).length;
      }
      const result = {
        read: read.reduce((sum, r) => sum + r.prices.length, 0), new: added, warnings: problems,
        message: 'Newest prices: ' + read.map((r) => Object.values(MARKET).find((m) => m.series === r.series).name.toLowerCase() + ' of ' + r.prices.at(-1).day).join(', ') + '.',
      };
      await finish(result);
      return result;
    });
  });
};

module.exports = { syncMarketPrices };
