// Yearly prices from the USGS Mineral Commodity Summaries. Replaced as a whole when the USGS publishes another file.
'use strict';

const { recordSync } = require('./run');
const { changedSeries } = require('../prices');

const HEADER = ['MCS chapter', 'Section', 'Commodity', 'Country', 'Statistics', 'Statistics_detail', 'Unit', 'Year', 'Value', 'Notes'];
const LEAST = 400; // the release of 2026 has 799 price rows; far fewer means a layout not understood

const say = (n) => Number(n).toLocaleString('en-US');

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') { field += '"'; i += 1; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',' || c === '\n') {
      row.push(field);
      field = '';
      if (c === '\n') { rows.push(row); row = []; }
    } else if (c !== '\r') field += c;
  }
  if (quoted) throw new Error('The price file was cut short.');
  if (field !== '' || row.length > 0) rows.push([...row, field]);
  return rows;
}

// '1,801' is a price, '500–12,000' a range; W (withheld), NA and words are neither.
const NUMBER = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`;
const ONE = new RegExp(`^(${NUMBER})$`);
const RANGE = new RegExp(`^(${NUMBER})\\s*[–-]\\s*(${NUMBER})$`);
const number = (s) => Number(s.replaceAll(',', ''));
function readValue(shown) {
  const range = RANGE.exec(shown);
  if (range) return { value: null, low: number(range[1]), high: number(range[2]) };
  return { value: ONE.test(shown) ? number(shown) : null, low: null, high: null };
}

function readPrices(bytes) {
  // The file of 2026 is Windows text without a mark; one in UTF-8 reads cleanly as such.
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
  const [header, ...rows] = parseCsv(text);
  if (!HEADER.every((name, i) => header?.[i]?.trim() === name)) throw new Error('The columns of the USGS price file have changed, so nothing was read. The earlier prices are kept.');
  const prices = [];
  for (const r of rows) {
    if (r.length < HEADER.length || r[4].trim() !== 'Price' || !/^\d{4}$/.test(r[7].trim())) continue;
    const shown = r[8].trim();
    // The notes of a whole series can say that one year was estimated; only a note that opens with it is about this figure.
    prices.push({ chapter: r[0].trim(), commodity: r[2].trim(), series: r[5].trim(), unit: r[6].trim(), year: Number(r[7]), ...readValue(shown), shown, estimated: /^estimated\b/i.test(r[9].trim()), note: r[9].trim() || null });
  }
  if (prices.length < LEAST) throw new Error('Only ' + say(prices.length) + ' prices were found in the USGS file, so nothing was changed.');
  return prices;
}

// The USGS edits its titles from year to year, and a price that is no longer found must not go unnoticed.
function warningsFor(rows) {
  const { lost, units } = changedSeries(rows);
  const list = (names) => names.slice(0, 8).join('; ') + (names.length > 8 ? ' and ' + say(names.length - 8) + ' more' : '') + '.';
  return [
    lost.length > 0 && 'Prices the Commodities page no longer finds in this release (src/prices.js): ' + list(lost),
    units.length > 0 && 'Prices now given in another unit, shown as the USGS writes it: ' + list(units),
  ].filter(Boolean);
}

const syncPrices = (client) => (db) => recordSync(db, 'usgs_prices', async (source, runId, { finish }) => {
  const release = await client.latest();
  const old = (await db.query('SELECT year, file_md5 FROM app.price_release')).rows[0];
  const about = 'Prices of the ' + release.year + ' release';
  if (old && old.file_md5 === release.md5) {
    const { rows } = await db.query('SELECT chapter, commodity, series, unit FROM app.price');
    return { read: rows.length, warnings: warningsFor(rows), message: about + ', not changed by the USGS since they were copied.' };
  }
  if (old && old.year > release.year) throw new Error('The newest release found is of ' + release.year + ', older than the one stored. Nothing was changed.');
  const prices = readPrices(await client.download(release));
  await db.query('BEGIN');
  try {
    await db.query('DELETE FROM app.price');
    await db.query(
      `INSERT INTO app.price (chapter, commodity, series, unit, year, value, low, high, shown, estimated, note)
       SELECT chapter, commodity, series, unit, year, value, low, high, shown, estimated, note FROM jsonb_to_recordset($1::jsonb)
           AS x (chapter text, commodity text, series text, unit text, year int, value float8, low float8, high float8, shown text, estimated boolean, note text)`,
      [JSON.stringify(prices)]
    );
    await db.query('DELETE FROM app.price_release');
    await db.query('INSERT INTO app.price_release (year, title, url, file_md5, uploaded_at) VALUES ($1, $2, $3, $4, $5)', [release.year, release.title, release.url, release.md5, release.uploadedAt]);
    const result = { read: prices.length, new: prices.length, message: about + ': ' + say(prices.length) + ' yearly figures.', warnings: warningsFor(prices) };
    await finish(result);
    await db.query('COMMIT');
    return result;
  } catch (err) {
    await db.query('ROLLBACK').catch(() => {});
    throw err;
  }
});

module.exports = { syncPrices, readPrices, readValue, parseCsv };
