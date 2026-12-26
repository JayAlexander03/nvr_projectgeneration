// Technical reports of mining projects in Nevada, collected by its survey: what a company found on a project, and where.
// Shown beside the scores, never in them: a report tells where companies looked, not where nothing is.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { stopIfShrunk, coveredStates } = require('./stage');
const { cutToStates, nearStates } = require('./mrds');
const { NAME, fromText } = require('./mine-minerals');

const SOURCE = 'reports_nv';
const FIELDS = ['ReportName', 'ProjectName', 'Company', 'Commodity', 'Year', 'ReportType', 'ReportURL'];

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => (value === null || value === undefined ? '' : String(value)).replaceAll('\0', '').replace(/\s+/g, ' ').trim() || null;

// Signs of elements between semicolons, now and then a word.
const SIGNS = { ce: ['ree'], la: ['ree'], y: ['ree'], nd: ['ree'], pd: ['pge'], pt: ['pge'], ree: ['ree'] };
function mineralsOf(value) {
  const minerals = new Set();
  const unknown = [];
  for (const word of (text(value) ?? '').split(/\s*[;,]\s*/).filter(Boolean)) {
    const sign = word.toLowerCase();
    const codes = SIGNS[sign] ?? (word.length <= 2 && NAME[sign] ? [sign] : fromText(word).map((c) => c.mineral));
    if (codes.length === 0) unknown.push(word);
    codes.forEach((c) => minerals.add(c));
  }
  return { minerals: [...minerals], unknown };
}

const syncReports = (db, arcgis) => recordSync(db, SOURCE, async (source, runId, { finish }) => {
  if ((await db.query('SELECT 1 FROM land.state LIMIT 1')).rowCount === 0) throw new Error('load the state boundaries first: npm run sync -- states');
  const counted = await arcgis.count(source.url);
  await stopIfShrunk(db, SOURCE, counted);
  const rows = [];
  await arcgis.readLayer(source.url, { fields: FIELDS, geometryPrecision: 6, onPage: async (page) => { rows.push(...page); } });
  if (rows.length < counted) throw new Error('stopped: ' + say(counted - rows.length) + ' of ' + say(counted) + ' reports could not be read. Nothing was changed.');
  const unknown = new Set();
  const reports = rows.map(({ properties: p, geometry }, i) => {
    const m = mineralsOf(p.Commodity);
    m.unknown.forEach((word) => unknown.add(word));
    const at = geometry?.coordinates;
    const url = text(p.ReportURL);
    return {
      id: i + 1, title: text(p.ProjectName) ?? text(p.ReportName) ?? 'Unnamed project', company: text(p.Company), commodities: text(p.Commodity), minerals: m.minerals,
      year: Number(p.Year) > 1900 ? Number(p.Year) : null, kind: text(p.ReportType), url: /^https:\/\//.test(url ?? '') ? url : null, x: at?.[0] ?? null, y: at?.[1] ?? null,
    };
  });
  const placed = reports.filter((r) => Number.isFinite(r.x) && Number.isFinite(r.y) && r.x >= -180 && r.x < 0 && r.y > 0 && r.y < 90);
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_report');
  await db.query(
    `CREATE TEMP TABLE stage_report AS SELECT id, title, company, commodities, minerals, year, kind, url, NULL::text AS state, ST_SetSRID(ST_MakePoint(x, y), 4326)::geometry(Point, 4326) AS geom
       FROM jsonb_to_recordset($1::jsonb) AS t (id int, title text, company text, commodities text, minerals text[], year int, kind text, url text, x float8, y float8)`,
    [JSON.stringify(placed)]
  );
  await cutToStates(db, 'stage_report', await coveredStates(db), await nearStates(db));
  const result = await inTransaction(db, async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM geo.report WHERE source_code = $1', [SOURCE])).rows[0].n;
    await db.query('DELETE FROM geo.report WHERE source_code = $1', [SOURCE]);
    const kept = (await db.query(
      `INSERT INTO geo.report (id, source_code, title, company, commodities, minerals, year, kind, url, state, geom)
       SELECT id, $1, title, company, commodities, minerals, year, kind, url, state, geom FROM stage_report`, [SOURCE]
    )).rowCount;
    if (kept === 0) throw new Error('stopped: no report lies in the covered states. Nothing was changed.');
    if (kept < before / 2) throw new Error('stopped: only ' + say(kept) + ' usable reports were found, against ' + say(before) + ' in the last sync. Nothing was changed.');
    const merged = {
      read: rows.length, message: say(kept) + ' reports of mining projects.',
      warnings: [
        placed.length < rows.length && say(rows.length - placed.length) + ' reports have no usable position.',
        unknown.size > 0 && 'Commodities the app does not know were left out: ' + [...unknown].slice(0, 8).join(', ') + '.',
      ].filter(Boolean),
    };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE stage_report').catch(() => {});
  return result;
});

module.exports = { syncReports, mineralsOf };
