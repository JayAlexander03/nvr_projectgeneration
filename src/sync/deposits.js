// Known deposits, from the USGS list of critical mineral deposits. Read whole at each sync: the file is small.
//
// They are drawn beside the scores and never feed one: some are also well-known districts (docs/phase-5-survey.md).
'use strict';

const { inTransaction } = require('../db');
const { unzip } = require('../unzip');
const { recordSync } = require('./run');
const { coveredStates } = require('./stage');
const { cutToStates, nearStates } = require('./mrds');
const { rebuildDepositPart } = require('./scores');
const { fromText } = require('./mine-minerals');

const LEAST = 1000; // version 3.0 has 1,271 in the whole country; far fewer means a file not understood
const COLUMNS = ['Deposit_na', 'Lat_WGS84', 'Long_WGS84', 'MinSystem', 'DepType', 'CritMin', 'DepCat', 'Prduction1', 'Resources1', 'Comments1', 'References', 'Links'];

const say = (n) => Number(n).toLocaleString('en-US');
const broken = (why) => new Error('The USGS file of deposits could not be read (' + why + '), so nothing was changed.');

// The rows of a dBase table, as text.
function readTable(bytes) {
  const [count, head, length] = [bytes.readUInt32LE(4), bytes.readUInt16LE(8), bytes.readUInt16LE(10)];
  const fields = [];
  for (let at = 32; at + 32 <= head && bytes[at] !== 13; at += 32) fields.push([bytes.toString('latin1', at, at + 11).replace(/\0.*/s, ''), bytes[at + 16]]);
  if (bytes.length < head + count * length) throw broken('the table is cut short');
  const rows = [];
  for (let i = 0; i < count; i += 1) {
    let at = head + i * length;
    if (bytes[at] === 0x2a) continue; // deleted
    at += 1;
    const row = {};
    for (const [name, size] of fields) {
      row[name] = bytes.toString('utf8', at, at + size).replace(/\0/g, '').replace(/\s+/g, ' ').trim();
      at += size;
    }
    rows.push(row);
  }
  return rows;
}

// Long texts run on over numbered columns, cut where the column is full: mostly at a space, now and then inside
// a number ("2,86" and "8,000 oz") or a unit ("l" and "bs"). 'None.' says nothing.
function joined(row, name) {
  const all = Object.keys(row).filter((k) => k.startsWith(name)).sort().map((k) => row[k]).filter(Boolean)
    .reduce((a, b) => a + ((/\d,\d{1,2}$/.test(a) && /^\d/.test(b)) || (/\d l$/.test(a) && /^bs?\b/.test(b)) ? '' : ' ') + b, '').trim();
  return /^(none\.?)?$/i.test(all) ? null : all;
}

function readDeposits(bytes) {
  const rows = readTable(unzip(bytes, /\.dbf$/i, broken));
  const lost = COLUMNS.filter((c) => !(c in (rows[0] ?? {})));
  if (lost.length > 0) throw broken('missing columns: ' + lost.join(', '));
  if (rows.length < LEAST) throw broken('only ' + say(rows.length) + ' deposits');
  const unknown = new Set();
  const deposits = rows.map((r, i) => {
    const minerals = new Set();
    for (const word of r.CritMin.split(/[,;]/).map((w) => w.trim()).filter(Boolean)) {
      const found = fromText(word);
      if (found.length === 0) unknown.add(word);
      for (const f of found) minerals.add(f.mineral);
    }
    // The fluorine of phosphate rock is not fluorite, as in mrds.js.
    if (/^phosphate/i.test(r.DepType)) minerals.delete('f');
    return {
      id: i + 1, name: r.Deposit_na || 'Unnamed deposit', system: r.MinSystem || null, kind: r.DepType || null, category: r.DepCat, has_resource: /resource/i.test(r.DepCat),
      production: joined(r, 'Prduction'), resources: joined(r, 'Resources'), remarks: joined(r, 'Comments'), sources: r.References || null, links: r.Links || null,
      lat: Number(r.Lat_WGS84), lon: Number(r.Long_WGS84), minerals: [...minerals],
    };
  });
  const placed = deposits.filter((d) => d.lat >= 15 && d.lat <= 72 && d.lon >= -180 && d.lon <= -60);
  if (placed.length < LEAST || !deposits.some((d) => d.has_resource)) throw broken('its positions or categories are not as before');
  return { deposits: placed, unplaced: deposits.length - placed.length, unknown: [...unknown] };
}

const syncDeposits = (client) => (db) => recordSync(db, 'usgs_deposits', async (source, runId, { finish }) => {
  const states = await coveredStates(db);
  if ((await db.query('SELECT 1 FROM land.state LIMIT 1')).rowCount === 0) throw new Error('load the state boundaries first: npm run sync -- states');
  const release = await client.deposits();
  const { deposits, unplaced, unknown } = readDeposits(await client.download(release));
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_deposit');
  await db.query(
    `CREATE TEMP TABLE stage_deposit AS
     SELECT x.id, x.name, NULL::text AS state, x.system, x.kind, x.has_resource, x.category, x.production, x.resources, x.remarks, x.sources, x.links, x.minerals,
            ST_SetSRID(ST_MakePoint(x.lon, x.lat), 4326)::geometry(Point, 4326) AS geom
       FROM jsonb_to_recordset($1::jsonb) AS x (id int, name text, system text, kind text, has_resource boolean, category text, production text, resources text,
            remarks text, sources text, links text, minerals text[], lon float8, lat float8)`,
    [JSON.stringify(deposits)]
  );
  // Those just over the border count for the ground on this side.
  await cutToStates(db, 'stage_deposit', states, await nearStates(db));
  const result = await inTransaction(db, async () => {
    await db.query('DELETE FROM geo.deposit');
    const kept = await db.query(
      `INSERT INTO geo.deposit (id, name, state, system, kind, has_resource, category, production, resources, remarks, sources, links, geom)
       SELECT id, name, state, system, kind, has_resource, category, production, resources, remarks, sources, links, geom FROM stage_deposit`
    );
    if (kept.rowCount === 0) throw broken('none lies in the covered states');
    await db.query('INSERT INTO geo.deposit_mineral (deposit_id, mineral_code) SELECT id, unnest(minerals) FROM stage_deposit');
    await rebuildDepositPart(db);
    const known = (await db.query('SELECT count(*)::int AS n FROM geo.deposit WHERE has_resource')).rows[0].n;
    const merged = {
      read: deposits.length + unplaced, new: kept.rowCount,
      message: 'Version ' + release.version + ': ' + say(kept.rowCount) + ' deposits in or near the covered states, ' + say(known) + ' of them with a documented resource.',
      warnings: [
        unknown.length > 0 && 'Minerals the app does not know were left out: ' + unknown.slice(0, 8).join(', ') + '.',
        unplaced > 0 && say(unplaced) + ' deposits have no usable position.',
      ].filter(Boolean),
    };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE stage_deposit');
  await db.query('VACUUM (ANALYZE) app.section_deposit').catch(() => {});
  return result;
});

module.exports = { syncDeposits, readDeposits };
