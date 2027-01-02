// Copies the Forest Service's own withdrawals beside BLM's in land.withdrawal.
//
// No field says whether mining claims are barred. So the kind of each one is
// worked out here from its type, name and comment, and land.withdrawal_rule
// says what each kind does. A comment that speaks of the mining laws outranks
// the kind. What is not recognised counts as closing.
'use strict';

const { underRules } = require('../land-rules');
const { recordSync, today } = require('./run');
const { shapeFrom } = require('./shape');
const { stopIfShrunk, takenOverNote, coveredStates, sqlList } = require('./stage');

const SOURCE = 'usfs_withdrawals';
const AGENCY = 'USFS';
const KNOWN_RECORDS = 3017; // the complete copy of 2 July 2026; the first load has no earlier one to compare with
const REGIONS = ['01', '02', '03', '04', '05', '06']; // the Forest Service regions of the covered states
const BATCH = 1000;
const LARGE_ACRES = 10000;

// The two copies of the source differ in letter case and line breaks.
const plain = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();
const upper = (value) => plain(value).toUpperCase();

// ------------------------------------------------- what the comment says

const STILL_OPEN = /\bNOT (WITHDRAWN (AND SEGREGATED )?)?(FROM )?(THE )?(OPERATION OF )?(THE )?(MINERAL LAWS|MINING LAWS|MINING AND MINERAL.LEASING LAWS)/g;
const METALS_ONLY = /CLOSED TO NON-?METALLIFEROUS MINERAL ENTRY[^.]*\. *OPEN TO METALLIFEROUS/g;
const CLOSED = [
  /(WITHDRAWN?|WITHDRAWS|WITHDRAWAL|CLOSED|SEGREGATED)\b[^.]*\bMINING LAWS/,
  /WITHDRAWN\b[^.]*\bINCLUDING THE MINING\b/,
  /WITHDRAWN\b[^.]*\bPROSPECTING, LOCATION/,
  /WITHDRAWS\b[^.]*\b(FROM|AND) MINING\b/,
  /OTHER THAN UNDER THE MINING LAWS/,
  /^ALL SEGREGATIONS EXCEPT MINERAL LEAS/,
];

// 'closes', 'closes_nonmetallic', 'open', or null when the comment does not
// settle it. One that says both, of different parts, counts as closing.
function statedEffect(comment) {
  // Only a full stop that ends a sentence may stop a pattern.
  const text = upper(comment).replace(/\bU\. ?S\. /g, 'US ').replace(/(\d)\.(\d)/g, '$1,$2');
  const rest = text.replace(STILL_OPEN, ' ').replace(METALS_ONLY, ' ');
  if (CLOSED.some((pattern) => pattern.test(rest))) return 'closes';
  if (text.search(METALS_ONLY) >= 0) return 'closes_nonmetallic';
  return text.search(STILL_OPEN) >= 0 ? 'open' : null;
}
const STATED_KIND = {
  closes: 'USFS CLOSED BY ITS ORDER', closes_nonmetallic: 'USFS METALS ONLY BY ITS ORDER', open: 'USFS OPEN BY ITS ORDER',
};

// ---------------------------------------------------------------- kinds

const POWER_SITE = /POWER ?SITE|\bPS[RC]\b|\bP\. ?S\. ?[RC]\b|WATER (POWER )?DESIGNATION|POWER WITHDRAWAL/;
// A project under licence or permit, unlike a power site, was not opened by the 1955 Act.
const POWER_PROJECT = /POWER PROJECT|\bPWR PROJ|\bF\. ?P\. ?C\b|\bFPC\b|FEDERAL POWER (COMMISSION|CLASSIFICATION)|\bPROJECT NO\b|\bPP \d|LICENSE|PRELIMINARY PERMIT/;

// The Geological Survey numbered its orders in one series per mineral and state,
// so an order without a mineral in its name belongs to one of them.
const MINERAL_KINDS = [
  [/OIL SHALE/, 'USFS OIL SHALE'],
  [/\bCOAL\b/, 'USFS COAL CLASSIFICATION'],
  [/PHOSPHATE/, 'USFS PHOSPHATE CLASSIFICATION'],
  [/\bOIL\b|PETROL/, 'USFS OIL AND GAS CLASSIFICATION'],
  [/GEOLOGICAL SURVEY ORDER/, 'USFS GEOLOGICAL SURVEY ORDER'],
];

const TYPE_KINDS = new Map([
  ['RECLAMATION WITHDRAWAL', 'USFS RECLAMATION'],
  ['ROADSIDE ZONE WITHDRAWAL', 'USFS ROADSIDE ZONE'],
  ['STREAMSIDE ZONE WITHDRAWAL', 'USFS STREAMSIDE ZONE'],
  ['WATERSHED WITHDRAWAL', 'USFS WATERSHED'],
  ['FLOOD CONTROL WITHDRAWAL', 'USFS FLOOD CONTROL'],
  ['WATER RESERVE WITHDRAWAL', 'USFS WATER RESERVE'],
  ['STOCK DRIVEWAY WITHDRAWAL', 'USFS STOCK DRIVEWAY'],
  ['FEDERAL GAME REFUGE WITHDRAWAL', 'USFS GAME REFUGE'],
  ['INTERNATIONAL BOUNDARY WITHDRAWAL', 'USFS BOUNDARY STRIP'],
  ['WITHDRAWAL ON OTHER AGENCY LAND', 'USFS SITE ON OTHER LAND'],
]);
const PURPOSE_KINDS = new Map([
  ['RECREATION SITE', 'USFS RECREATION'], ['RECREATION AREA', 'USFS RECREATION'],
  ['ADMINISTRATIVE SITE', 'USFS ADMINISTRATIVE SITE'],
]);
const KNOWN_TYPES = new Set([
  ...TYPE_KINDS.keys(), 'WITHDRAWAL', 'POWER WITHDRAWAL', 'MINERAL CLASSIFICATION WITHDRAWAL',
  'FERC WITHDRAWAL', 'STUDY OR REVIEW AREA WITHDRAWAL',
]);

function powerKind(names) {
  if (/PUBLIC WATER RESERVE/.test(names)) return 'USFS WATER RESERVE';
  if (/BUREAU OF RECLAMATION/.test(names)) return 'USFS RECLAMATION';
  return POWER_SITE.test(names) && !POWER_PROJECT.test(names) ? 'USFS POWER' : 'USFS POWER PROJECT';
}

function kindOf(p) {
  const stated = statedEffect(p.comments);
  if (stated) return STATED_KIND[stated];
  const type = upper(p.areatype);
  const purpose = upper(p.withdrawal_purpose);
  const names = [p.areaname, p.casename, p.comments].map(upper).join(' | ');
  if (type === 'POWER WITHDRAWAL' || type === 'FERC WITHDRAWAL' || (type === 'WITHDRAWAL' && purpose === 'POWER WITHDRAWAL')) {
    return powerKind(names);
  }
  if (type === 'MINERAL CLASSIFICATION WITHDRAWAL') {
    if (/BUREAU OF RECLAMATION/.test(names)) return 'USFS RECLAMATION';
    return (MINERAL_KINDS.find(([pattern]) => pattern.test(names)) || [])[1] ?? 'USFS MINERAL WITHDRAWAL';
  }
  if (TYPE_KINDS.has(type)) return TYPE_KINDS.get(type);
  // Some power sites are filed under the general type.
  if (/POWER ?SITE|WATER POWER DESIGNATION/.test(names) && !POWER_PROJECT.test(names)) return 'USFS POWER';
  return PURPOSE_KINDS.get(purpose) ?? TYPE_KINDS.get(purpose) ?? 'USFS WITHDRAWAL';
}

// ------------------------------------------------------------- one record

const FILLER = /^(LOS CONVERSION WITHDRAWAL CASE|WITHDRAWAL|NONE|UNKNOWN|)$/;
function nameOf(p) {
  const [area, order] = [plain(p.areaname), plain(p.casename)];
  if (FILLER.test(upper(order)) || upper(area).includes(upper(order))) return area || order || null;
  if (FILLER.test(upper(area)) || upper(order).includes(upper(area))) return order;
  return area + '; ' + order;
}

const day = (value) => (/^\d{4}[-/]\d\d[-/]\d\d/.test(value || '') ? value.slice(0, 10).replaceAll('/', '-') : null);

function recordOf(feature, date) {
  const p = Object.fromEntries(Object.entries(feature.properties || {}).map(([k, v]) => [k.toLowerCase(), v]));
  const [ordered, expires] = [day(p.actiondate), day(p.expirationdate)];
  const expired = (expires !== null && expires < date) ||
    [p.comments, p.areaname, p.casename].some((v) => /^EXPIRED\b|\(EXPIRED\)$/.test(upper(v)));
  return {
    // Some copies write the id in braces, some in small letters.
    id: upper(p.withdrawalid).replace(/[{}]/g, '') || null,
    region: plain(p.region),
    type: upper(p.areatype),
    name: nameOf(p),
    kind: kindOf(p),
    disposition: expired ? 'Expired' : 'Authorized',
    action: [ordered && 'Ordered ' + ordered, expires && 'expires ' + expires].filter(Boolean).join(', ') || null,
    acres: Number.isFinite(p.gis_acres) ? p.gis_acres : null,
    comment: plain(p.comments) || null,
    geometry: feature.geometry ?? null,
  };
}

// ----------------------------------------------------------------- source

// A filter that lets every record through, different each day: Hub hands out a
// ready copy again when it is asked the same question twice.
const freshFilter = (date) => 'objectid > -' + date.replaceAll('-', '');

// The newest complete copy: a fresh one, else the older one Hub keeps.
// Everything comes from one copy, so its parts are never of different age.
async function readCopy(db, hub, url, { date, onWait }) {
  try {
    const { features, date: made } = await hub.download(url, { where: freshFilter(date), onWait });
    return { features, copied: today(made), fresh: true };
  } catch (err) {
    const { features, date: made } = await hub.download(url).catch((second) => {
      throw new Error('stopped: ' + err.message + '. The older copy failed too: ' + second.message + '. Nothing was changed.');
    });
    const copied = today(made);
    const stored = (
      await db.query('SELECT max(last_seen)::text AS day FROM land.withdrawal WHERE agency = $1', [AGENCY])
    ).rows[0].day;
    if (stored && stored > copied) {
      throw new Error(
        'stopped: ' + err.message + '. The only other copy is of ' + copied + ', older than the stored one of ' +
        stored + '. Nothing was changed.'
      );
    }
    return { features, copied, fresh: false, reason: err.message };
  }
}

async function stopIfIncomplete(db, records) {
  await stopIfShrunk(db, SOURCE, records.length);
  if (records.length < KNOWN_RECORDS * 0.9 && !takenOverNote(SOURCE)) {
    throw new Error(
      'stopped: the copy has only ' + records.length + ' records, against ' + KNOWN_RECORDS +
      ' in July 2026. Nothing was changed.'
    );
  }
  const present = new Set(records.map((r) => r.region));
  const missing = REGIONS.filter((region) => !present.has(region));
  if (missing.length > 0) {
    throw new Error('stopped: the copy has nothing for Forest Service region ' + missing.join(', ') + '. Nothing was changed.');
  }
  const odd = records.length - new Set(records.map((r) => r.id).filter(Boolean)).size;
  if (odd > 0) throw new Error('stopped: ' + odd + ' records repeat a withdrawal id or have none. Nothing was changed.');
}

// ------------------------------------------------------------------ stage

async function stage(db, records, states, onRead) {
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_usfs');
  await db.query(
    `CREATE TEMP TABLE stage_usfs (id text, region text, name text, kind text, disposition text, action text,
            acres numeric, comment text, state text, keep boolean, geom geometry(MultiPolygon, 4326))`
  );
  for (let i = 0; i < records.length; i += BATCH) {
    const rows = records.slice(i, i + BATCH);
    await db.query(
      `INSERT INTO stage_usfs (id, region, name, kind, disposition, action, acres, comment, geom)
       SELECT id, region, name, kind, disposition, action, acres, comment, ${shapeFrom('geometry')}
         FROM jsonb_to_recordset($1::jsonb) AS t (id text, region text, name text, kind text, disposition text,
              action text, acres numeric, comment text, geometry jsonb)`,
      [JSON.stringify(rows).replaceAll('\\u0000', '')]
    );
    await onRead(i + rows.length);
  }
  // The state that holds most of it. Without a shape the region has to do.
  await db.query(
    `UPDATE stage_usfs s SET
            state = (SELECT st.code FROM land.state st WHERE ST_Intersects(st.geom, s.geom)
                      ORDER BY ST_Area(ST_Intersection(st.geom, s.geom)) DESC, st.code LIMIT 1),
            keep = CASE WHEN s.geom IS NULL THEN s.region = ANY($1)
                        ELSE EXISTS (SELECT 1 FROM land.state st
                                      WHERE st.code IN ${sqlList(states)} AND ST_Intersects(st.geom, s.geom)) END`,
    [REGIONS]
  );
  await db.query('DELETE FROM stage_usfs WHERE NOT keep');
  await db.query('ANALYZE stage_usfs');
}

// ------------------------------------------------------------------- save

// The Forest Service gave every withdrawal a new id between July and December
// 2026. A stored one whose id is gone takes the new id when exactly one new
// record has its name and, within 1%, its acreage. A decision on the single
// case goes along.
async function followNewIds(db) {
  const { rows } = await db.query(
    `WITH gone AS (
       SELECT w.case_number, upper(w.case_name) AS name, w.acres FROM land.withdrawal w
        WHERE w.agency = $1 AND w.is_current AND NOT EXISTS (SELECT 1 FROM stage_usfs s WHERE s.id = w.case_number)
     ), added AS (
       SELECT s.id, upper(s.name) AS name, s.acres FROM stage_usfs s
        WHERE NOT EXISTS (SELECT 1 FROM land.withdrawal w WHERE w.agency = $1 AND w.case_number = s.id)
     ), alike AS (
       SELECT g.case_number AS old, a.id AS new, count(*) OVER (PARTITION BY g.case_number) AS news,
              count(*) OVER (PARTITION BY a.id) AS olds
         FROM gone g JOIN added a ON a.name = g.name AND abs(a.acres - g.acres) <= greatest(0.01 * g.acres, 0.1)
     ), pair AS (
       SELECT old, new FROM alike WHERE news = 1 AND olds = 1
     ), renamed AS (
       UPDATE land.withdrawal w SET case_number = p.new FROM pair p WHERE w.agency = $1 AND w.case_number = p.old
     ), decided AS (
       UPDATE land.withdrawal_case_rule c SET case_number = p.new FROM pair p WHERE c.agency = $1 AND c.case_number = p.old
     ), settled AS ( -- and so does a setting on the Rules page
       UPDATE app.land_rule r SET item = p.new FROM pair p WHERE r.layer = 'withdrawal' AND starts_with(r.category, $1 || ':') AND r.item = p.old
     )
     SELECT count(*)::int AS n FROM pair`,
    [AGENCY]
  );
  return rows[0].n;
}

async function save(db, copied) {
  const known = (await db.query('SELECT count(*)::int AS n FROM land.withdrawal WHERE agency = $1', [AGENCY])).rows[0].n;
  const renumbered = await followNewIds(db);
  const saved = await db.query(
    `INSERT INTO land.withdrawal AS w (agency, case_number, case_name, product_code, disposition, last_action,
            geo_state, acres, land_description, first_seen, last_seen, geom)
     SELECT $1, id, name, kind, disposition, action, state, acres, comment, $2, $2, geom FROM stage_usfs
     ON CONFLICT (agency, case_number) DO UPDATE
        SET case_name = EXCLUDED.case_name, product_code = EXCLUDED.product_code, disposition = EXCLUDED.disposition,
            last_action = EXCLUDED.last_action, geo_state = coalesce(EXCLUDED.geo_state, w.geo_state),
            acres = EXCLUDED.acres, land_description = EXCLUDED.land_description, last_seen = EXCLUDED.last_seen,
            is_current = true, geom = coalesce(EXCLUDED.geom, w.geom)
     RETURNING xmax = 0 AS inserted`,
    [AGENCY, copied]
  );
  const gone = await db.query(
    `UPDATE land.withdrawal w SET is_current = false
      WHERE w.agency = $1 AND w.is_current AND NOT EXISTS (SELECT 1 FROM stage_usfs s WHERE s.id = w.case_number)
     RETURNING w.case_name, w.acres::float8 AS acres`,
    [AGENCY]
  );
  await db.query('SELECT land.apply_withdrawal_rules()');
  return {
    kept: saved.rowCount, renumbered, gone: gone.rows,
    added: known === 0 ? undefined : saved.rows.filter((r) => r.inserted).length,
  };
}

const n = (x) => x.toLocaleString('en-US');

async function warningsFor(db, { copy, records, gone, renumbered }) {
  const warnings = [];
  if (!copy.fresh) warnings.push('This is an older copy, of ' + copy.copied + ': a fresh one could not be had (' + copy.reason + ').');
  const newTypes = [...new Set(records.map((r) => r.type).filter((type) => !KNOWN_TYPES.has(type)))].sort();
  if (newTypes.length > 0) {
    warnings.push('Types not seen before, counted as closing unless their comment or purpose says otherwise: ' + newTypes.map((t) => t || '(blank)').join('; ') + '.');
  }
  const check = (
    await db.query(
      `SELECT count(*) FILTER (WHERE effect IS NULL)::int AS undecided,
              count(*) FILTER (WHERE effect IS DISTINCT FROM 'open' AND geom IS NULL)::int AS closing_no_shape
         FROM land.withdrawal WHERE is_current AND agency = $1`,
      [AGENCY]
    )
  ).rows[0];
  if (check.undecided > 0) warnings.push(n(check.undecided) + ' have no rule yet, so it is not decided whether they close land.');
  if (check.closing_no_shape > 0) {
    warnings.push(n(check.closing_no_shape) + ' that close land, or may close it, have no shape and cannot be mapped.');
  }
  const large = gone.filter((g) => g.acres >= LARGE_ACRES).sort((a, b) => b.acres - a.acres);
  if (large.length > 0) {
    warnings.push('Large withdrawals no longer listed: ' + large.slice(0, 5).map((g) => g.case_name).join('; ') +
      (large.length > 5 ? ' and ' + (large.length - 5) + ' more' : '') + '.');
  }
  // A decision on a single withdrawal that could not be carried to a new id: without it the rule of the kind applies, and closed ground could read open.
  const stray = (
    await db.query(
      `SELECT c.case_number AS id, c.effect, w.case_name AS name, w.acres::float8 AS acres
         FROM land.withdrawal_case_rule c LEFT JOIN land.withdrawal w ON w.agency = c.agency AND w.case_number = c.case_number
        WHERE c.agency = $1 AND w.is_current IS NOT TRUE ORDER BY w.acres DESC NULLS LAST, c.case_number`,
      [AGENCY]
    )
  ).rows;
  if (stray.length > 0) {
    warnings.push('Decisions on single withdrawals that no longer apply, because the withdrawal is not listed under its id: ' +
      stray.slice(0, 10).map((s) => (s.name ?? 'unknown') + (s.acres === null ? '' : ', ' + n(Math.round(s.acres)) + ' acres') + ' (' + s.effect + ', ' + s.id + ')').join('; ') +
      (stray.length > 10 ? ' and ' + (stray.length - 10) + ' more' : '') +
      '. Move each to the new id, or delete it if the withdrawal was revoked.');
  }
  if (renumbered > 0) warnings.push('The Forest Service gave ' + n(renumbered) + ' withdrawals a new id; they were matched by name and acreage.');
  return warnings;
}

function syncUsfsWithdrawals(db, hub, { date = today(), onProgress = () => {} } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish, progress }) => {
    if ((await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n === 0) {
      throw new Error('load the state boundaries first: npm run sync -- states');
    }
    const states = await coveredStates(db);
    const copy = await readCopy(db, hub, source.url, { date, onWait: (listed) => progress(0, listed ?? null) });
    const records = copy.features.map((feature) => recordOf(feature, date));
    await stopIfIncomplete(db, records);
    await progress(0, records.length);
    await stage(db, records, states, async (done) => {
      await progress(done, records.length);
      onProgress(done, records.length);
    });

    const result = await underRules(db, async () => {
      const saved = await save(db, copy.copied);
      const noShape = (await db.query('SELECT count(*)::int AS n FROM stage_usfs WHERE geom IS NULL')).rows[0].n;
      const merged = {
        read: records.length, noShape, new: saved.added, closed: saved.gone.length,
        message: 'Copy of ' + copy.copied + '. ' + n(saved.kept) + ' of ' + n(records.length) + ' withdrawals touch a covered state.',
        warnings: await warningsFor(db, { copy, records, ...saved }),
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_usfs').catch(() => {});
    await db.query('ANALYZE land.withdrawal').catch(() => {});
    return result;
  });
}

module.exports = { syncUsfsWithdrawals, kindOf, statedEffect };
