// Monthly average prices from the file of the World Bank. No score reads them.
'use strict';

const { inTransaction } = require('../db');
const { unzip } = require('../unzip');
const { recordSync, today } = require('./run');
const { MONTHLY } = require('../prices');

const SHEET = 'Monthly Prices';
const YEARS = 5; // kept
const JUMP = 4; // a price this many times that of the month before is another unit, not the market

const broken = (why) => new Error('The price file of the World Bank could not be read (' + why + '), so nothing was changed.');
const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const plain = (xml) => xml.replace(/&(?:(lt|gt|quot|apos|amp)|#(\d+));/g, (_, name, code) => (name ? ENTITIES[name] : String.fromCodePoint(Number(code))));
const texts = (xml) => [...xml.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((m) => plain(m[1])).join('');
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The rows of one sheet of an Excel file: each a map of column letters to text.
function readSheet(bytes, title) {
  const file = (name) => unzip(bytes, new RegExp('^' + literal(name) + '$'), broken).toString('utf8');
  const id = [...file('xl/workbook.xml').matchAll(/<sheet [^>]*>/g)].map((m) => m[0]).find((s) => plain(/ name="([^"]*)"/.exec(s)?.[1] ?? '') === title)?.match(/ r:id="([^"]*)"/)?.[1];
  const target = id && [...file('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*>/g)].map((m) => m[0]).find((r) => r.includes(' Id="' + id + '"'))?.match(/ Target="([^"]*)"/)?.[1];
  if (!target) throw broken('it has no sheet called ' + title);
  const shared = [...file('xl/sharedStrings.xml').matchAll(/<si(?: [^>]*)?>(.*?)<\/si>/gs)].map((m) => texts(m[1]));
  const sheet = file(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
  return [...sheet.matchAll(/<row [^>]*?(?:\/>|>(.*?)<\/row>)/gs)].map((row) => new Map([...(row[1] ?? '').matchAll(/<c ([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].map(([, about, inside = '']) => {
    const value = /<v>([^<]*)<\/v>/.exec(inside)?.[1];
    const text = / t="s"/.test(' ' + about) ? shared[Number(value)] : value === undefined ? texts(inside) : plain(value);
    return [/(?:^| )r="([A-Z]+)\d+"/.exec(about)?.[1], (text ?? '').trim()];
  })));
}

// { months: ['2026-11-01', ...], prices: Map(column title -> { unit, values: Map(day -> number) }) }
function readPriceFile(bytes) {
  const rows = readSheet(bytes, SHEET);
  const first = rows.findIndex((r) => /^\d{4}M\d{2}$/.test(r.get('A') ?? ''));
  if (first < 2) throw broken('its rows of months were not found');
  const [titles, units] = [rows[first - 2], rows[first - 1]];
  const months = [];
  const prices = new Map();
  for (const [column, title] of titles) if (title) prices.set(title.replace(/[\s*]+$/, ''), { column, unit: units.get(column) ?? '', values: new Map() });
  for (const row of rows.slice(first)) {
    const [, year, month] = /^(\d{4})M(0[1-9]|1[0-2])$/.exec(row.get('A') ?? '') ?? [];
    if (!year) continue;
    const day = year + '-' + month + '-01';
    if (months.length > 0 && day <= months.at(-1)) throw broken('its months are out of order');
    months.push(day);
    for (const p of prices.values()) {
      const text = row.get(p.column) ?? '';
      if (/^(\u2026|\.+|)$/.test(text)) continue; // no price that month
      const value = Number(text);
      if (!(value > 0) || !Number.isFinite(value)) p.wrong = day; // the latest such month
      else p.values.set(day, value);
    }
  }
  return { months, prices };
}

const syncMonthlyPrices = (client) => (db, _arcgis, { now = today() } = {}) => recordSync(db, 'wb_prices', async (source, runId, { finish }) => {
  const { months, prices } = readPriceFile(await client.monthlyPrices());
  const newest = months.at(-1);
  const kept = new Map((await db.query("SELECT series, max(day)::text AS day FROM app.market_price WHERE series LIKE 'wb:%' GROUP BY 1")).rows.map((r) => [r.series, r.day]));
  if (newest > now) throw broken('it holds a month to come');
  if ([...kept.values()].some((day) => day > newest)) throw broken('it is older than the one read before');
  const from = Number(now.slice(0, 4)) - YEARS + now.slice(4, 8) + '01';
  const read = [];
  const problems = [];
  for (const { series, name, column, from: unit } of Object.values(MONTHLY)) {
    const found = prices.get(column);
    const list = [...(found?.values ?? [])].filter(([day]) => day >= from);
    const why = !found ? 'the file no longer has a column ' + column
      : found.unit !== unit ? 'its unit is now ' + found.unit + ', not ' + unit
      : found.wrong >= from ? 'a figure could not be read'
      : list.length === 0 ? 'the file has no price of the last ' + YEARS + ' years'
      : list.at(-1)[0] < (kept.get(series) ?? '') ? 'a month read before is gone'
      : list.some(([, v], i) => i > 0 && Math.max(v / list[i - 1][1], list[i - 1][1] / v) >= JUMP) ? 'a price jumps too far to be believed' : null;
    if (why) problems.push(name + ': ' + why + '.' + (kept.has(series) ? ' The prices read before are kept.' : ''));
    else {
      read.push({ series, list });
      if (list.at(-1)[0] < newest) problems.push(name + ': the file has no price after ' + list.at(-1)[0].slice(0, 7) + '.');
    }
  }
  if (read.length === 0) throw broken('none of its prices are as expected');
  return inTransaction(db, async () => {
    // A later file can put earlier months right, so each price is replaced whole.
    await db.query('DELETE FROM app.market_price WHERE series = ANY ($1)', [read.map((r) => r.series)]);
    await db.query('INSERT INTO app.market_price (series, day, value) SELECT x.series, x.day, x.value FROM jsonb_to_recordset($1::jsonb) AS x (series text, day date, value float8)',
      [JSON.stringify(read.flatMap(({ series, list }) => list.map(([day, value]) => ({ series, day, value }))))]);
    const result = {
      read: read.reduce((n, r) => n + r.list.length, 0),
      new: read.reduce((n, r) => n + r.list.filter(([day]) => day > (kept.get(r.series) ?? '')).length, 0),
      warnings: problems, message: read.length + ' prices up to ' + newest.slice(0, 7) + '.',
    };
    await finish(result);
    return result;
  });
});

module.exports = { syncMonthlyPrices, readPriceFile };
