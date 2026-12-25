// Copies records of rare earths and fluorite from the USGS (USMIN) and the
// state surveys into geo.mrds, beside the MRDS records.
//
// Each source is read whole and picked over here, not at the source: the
// commodities are free text there, and a search for "fluor" or "RE" on a server
// also finds fluorescent and rhenium.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { stopIfShrunk, coveredStates } = require('./stage');
const { usableNames, cutToStates, nearStates, GENERIC, ADDED } = require('./mrds');

const REE = 'REE';
const FLUORITE = 'Fluorine-Fluorite';
const CODES = { [REE]: 'REE', [FLUORITE]: 'F' }; // the names app.commodity counts
const PAGE = 1000; // the most every one of these servers sends at once
const NEVADA_MAP_M = 10000;

const text = (value) => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());
const joined = (...parts) => parts.map(text).filter(Boolean).join(' ') || null;
const sentence = (label, value) => (text(value) ? label + ': ' + text(value).replace(/\.+$/, '') + '.' : null);
const say = (n) => Number(n).toLocaleString('en-US');

// --------------------------------------------------- reading the commodities

// Rare earths, the elements that are rare earths and the minerals mined for them. Not thorium, scandium or uranium alone.
const RARE_EARTHS = new RegExp('\\b(rare[\\s-]*ear?ths?|[HL]?REEs?|cerium|lanthanum|yttrium|neodymium|praseodymium|samarium|europium|gadolinium|terbium|dysprosium|'
  + 'holmium|erbium|thulium|ytterbium|lutetium|monazite|xenotime|bastn(?:ae|\u00e4|a)site|allanite|euxenite|samarskite|fergusonite|gadolinite|cerite|cerianite|'
  + 'synch[iy]site|parisite|ancylite)\\b', 'gi');
const FLUORITES = /\b(fluorite|flourite|fluorspare?|flourspar|fluorine)\b/gi;
const PHOSPHATE = /\bphosph(ates?|orus|orites?)\b/i;

// Whether the text names one of the words and neither doubts it ("euxenite?") nor denies it ("no rare earths").
// A question mark, a "no" or a "probably" reaches as far as the next comma or stop: "Thorium, cerium, uranium?" doubts only the uranium.
function names(value, words) {
  const all = text(value) ?? '';
  return [...all.matchAll(words)].some((m) => {
    const after = all.slice(m.index + m[0].length);
    const before = all.slice(0, m.index);
    return !/^[^,;.()]*\?/.test(after) && !/^\s*((is|are|was|were)\s+)?(not|absent|lacking)\b/i.test(after)
      && !/\b(no|not|nor|without|lacks?|probably|possibly|appear(s|ed)? to be)\b[^,;.]*$/i.test(before);
  });
}

// The commodities of a record from its own list of them. Fluorine in phosphate rock is not fluorite.
function fromText(value) {
  const found = [];
  if (names(value, RARE_EARTHS)) found.push({ name: REE });
  if (names(value, FLUORITES)) found.push({ name: FLUORITE, whyNot: PHOSPHATE.test(value) ? 'phosphate' : null });
  return found;
}

// ---------------------------------------------------------------- the sources
//
// `layers`: the layers read, found by name or, without one, the address itself.
// `records(rows, ...)`: gets the rows of each layer as { p: fields, at: [lon, lat] or null }
// and gives { number, name, status, commodities, all, note, at, srid, mrdsNumber, url }.

const byKey = (rows, key) => {
  const groups = new Map();
  for (const row of rows) {
    const k = text(key(row.p));
    if (k === null) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(row);
  }
  return groups;
};

const metresApart = (a, b) => 111195 * Math.hypot((a[0] - b[0]) * Math.cos((a[1] * Math.PI) / 180), a[1] - b[1]);
const slug = (value) => (text(value) ?? 'unnamed').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

// One record per deposit: the point nearest to all its others stands for it, an occurrence before a mine feature.
function usmin(rows) {
  const sites = byKey(rows.filter((r) => r.p.Ftr_Group !== 'Mineral Region'), (p) => p.Site_ID);
  return [...sites].map(([number, points]) => {
    const all = [...new Set(points.flatMap((r) => (r.p.Commodity ?? '').split(';')).map(text).filter(Boolean))].join('; ');
    const placed = points.filter((r) => r.at);
    const kept = placed.length > 0 ? placed : points;
    const total = (r) => (r.at ? kept.reduce((sum, o) => sum + metresApart(r.at, o.at), 0) : 0);
    const lead = kept.map((r) => ({ r, feature: r.p.Ftr_Group === 'Mineral Occurrence' ? 0 : 1, total: total(r) }))
      .sort((a, b) => a.feature - b.feature || a.total - b.total || String(a.r.p.Ftr_ID).localeCompare(String(b.r.p.Ftr_ID)))[0].r;
    const farthest = lead.at ? Math.max(...kept.map((r) => metresApart(lead.at, r.at))) : 0;
    return {
      number, all, at: lead.at, commodities: fromText(all),
      name: text((lead.p.Ftr_Name ?? '').split(',')[0]), status: lead.p.Ftr_Type,
      note: joined(
        points.length > 1 ? `One of ${points.length} points the USGS gives for this deposit` + (farthest >= 1000 ? `, the farthest ${(farthest / 1000).toFixed(1)} km away.` : '.') : null,
        sentence('Position', lead.p.Pt_Def), sentence('Reference', lead.p.Ref_ID)
      ),
    };
  });
}

function idaho(rows) {
  return rows.map(({ p, at }) => {
    const [name, ...others] = (p.NameList ?? '').split(',').map(text).filter(Boolean);
    // The survey's own flag misses some that it calls placers or black sand.
    const placer = p.Placer === 1 || /\bblack sands?\b/i.test(p.CommodityList ?? '') || /\bplacers?\b/i.test(p.NameList ?? '');
    return {
      number: p.IGSID, name, status: p.Producer === 1 ? 'Producer' : null, all: p.CommodityList, at,
      commodities: fromText(p.CommodityList).map((c) => (c.name === REE && placer ? { ...c, whyNot: 'placer' } : c)),
      note: joined(placer ? 'A placer.' : null, sentence('Also called', others.join(', '))),
    };
  });
}

// Utah gives codes with spaces between them: REE is rare earths, RE is rhenium. It has no number of its own, so the place stands for it.
const UTAH = { REE: ['REE', 'RAE', 'MON', 'Y', 'LA', 'CE', 'YB', 'ND'], [FLUORITE]: ['F'] };
function utah(rows) {
  const codes = (value) => (value ?? '').split(/[\s,;]+/);
  return rows.map(({ p, at }) => {
    const has = (field, name) => codes(p[field]).some((c) => UTAH[name].includes(c));
    const phosphate = codes(p.COMMODITY).includes('P');
    return {
      number: p.UTM_E_NAD83 && p.UTM_N_NAD83 ? p.UTM_E_NAD83 + '-' + p.UTM_N_NAD83 : slug(p.SITE_NAME),
      name: p.SITE_NAME, status: p.STATUS, all: p.COMMODITY, at,
      commodities: [REE, FLUORITE].filter((name) => has('COMMODITY', name)).map((name) => ({
        name, whyNot: name === FLUORITE && phosphate ? 'phosphate' : null,
        importance: has('MAJOR', name) ? 'Primary' : has('MINOR', name) ? 'Secondary' : has('OCCURRENCE', name) ? 'Tertiary' : 'Unknown',
      })),
      note: joined(sentence('Also called', p.SYNONYM), sentence('Ore minerals', p.ORE_MINERALS)),
    };
  });
}

// Wyoming marks each commodity with a code it does not explain. T stands on ordinary amounts in analyses
// of a gold mine, iron prospects and shale, so it is taken for a trace and does not count.
function wyoming(rows) {
  // Samples of one prospect are listed one by one, under the same second name at the same point: they are one record.
  const groups = byKey(rows.map((r, i) => ({ ...r, i })), ({ Site_ID, Site_Name_Secondary: name }) => (text(name) ? text(name).toLowerCase() : 'only ' + Site_ID));
  const samples = new Map();
  for (const list of groups.values()) {
    for (const r of list) {
      const first = list.find((o) => String(o.at) === String(r.at));
      samples.set(first.p, [...(samples.get(first.p) ?? []), r.p]);
    }
  }
  const lines = (list, field) => [...new Set(list.map((p) => text(p[field])).filter(Boolean))].join('; ');
  return rows.filter(({ p }) => samples.has(p)).map(({ p: first, at }) => {
    const list = samples.get(first);
    const p = list.length === 1 ? first : { ...first, ...Object.fromEntries(['Com_Group', 'Com_Group__Add', 'Com_Desc', 'CS_Phos', 'CS_OtherIndusMin', 'Other_Commodities',
      'Major_Minerals', 'Minor_Minerals_Elements'].map((field) => [field, lines(list, field)])), CS_REE: list.map((o) => text(o.CS_REE)).filter(Boolean).sort((a, b) => (a === 'T') - (b === 'T'))[0] };
    const code = text(p.CS_REE);
    const listed = fromText(joined(p.Other_Commodities, p.Com_Desc));
    const minerals = [p.Major_Minerals, p.Minor_Minerals_Elements].map(text).filter(Boolean).join('; ');
    const commodities = [];
    if (code || listed.some((c) => c.name === REE)) commodities.push({ name: REE, whyNot: code === 'T' ? 'trace' : null });
    // Fluorite is often only what surrounds the ore: it counts where the survey codes an industrial mineral, or names the place after it.
    if ((text(p.CS_OtherIndusMin) && names(minerals, FLUORITES)) || names(p.Site_Name_Primary, FLUORITES)) {
      commodities.push({ name: FLUORITE, whyNot: text(p.CS_Phos) ? 'phosphate' : null });
    }
    return {
      number: p.Site_ID, name: p.Site_Name_Primary, status: p.Site_Designation, at, commodities,
      all: [p.Com_Group, p.Com_Group__Add, p.Other_Commodities].map(text).filter(Boolean).join('; '),
      note: joined(
        code ? `Rare earths are coded ${code}` + (code === 'T' ? ', probably a trace.' : ' (not explained by the source).') : null,
        list.length > 1 ? 'Samples of one place: ' + lines(list, 'Site_Name_Primary') + '.' : null,
        /\bapprox/i.test(p.Site_Desc ?? '') ? 'The position is approximate.' : null,
        sentence('Also called', p.Site_Name_Secondary), sentence('Minerals', minerals)
      ),
    };
  });
}

// The nonmetallic list numbers its records apart from the two metallic ones.
function washington(nonmetallic, gold, metallic) {
  const metal = ({ p, at }) => ({
    number: p.SITE_ID, name: p.SITE_NAME, all: p.COMMODITIES, at, commodities: fromText(p.COMMODITIES).map((c) => (
      { ...c, importance: names(p.PRIMARY_COMMODITY, c.name === REE ? RARE_EARTHS : FLUORITES) ? 'Primary' : 'Unknown' })),
    note: joined(sentence('Position', p.LOCATION_ACCURACY), sentence('Also called', p.ALTERNATE_NAMES), sentence('Ore minerals', p.ORE_MINERALS)),
  });
  return [
    ...nonmetallic.map(({ p, at }) => ({
      number: text(p.SITE_ID) && 'N' + p.SITE_ID, name: p.SITE_NAME, all: p.MINERAL, at, commodities: fromText(p.MINERAL),
      note: joined(text(p.LOCATION_ACCURACY) ? 'Position known to: ' + text(p.LOCATION_ACCURACY) + '.' : null, p.SITE_DESCRIPTION),
    })),
    ...gold.map(metal), ...metallic.map(metal),
  ];
}

// One row per mine and commodity.
function montana(rows) {
  return [...byKey(rows, (p) => p.AimId)].map(([number, lines]) => {
    const { p, at } = lines[0];
    const all = [...new Set(lines.map((r) => text(r.p.commodity)).filter(Boolean))].join(', ');
    return {
      number, name: p.Name, all, at, commodities: fromText(all), mrdsNumber: text(p.MRDS),
      note: joined(/PLACER/i.test(p.PropType ?? '') ? 'A placer.' : null, sentence('Also called', p.AltName), sentence('The source names the MRDS record', p.MRDS)),
    };
  });
}

// The critical minerals list has no number, so name and place stand for it. The industrial minerals were read off a map of
// 1:1,000,000, up to 6 km from the same mines on the newer list: those within NEVADA_MAP_M of one are left out.
function nevada(critical, industrial) {
  const newer = critical.map(({ p, at }) => {
    const lon = p.Longitude__WGS84_ ?? p.Longitude;
    const lat = p.Latitude__WGS84_ ?? p.Latitude;
    const place = at ?? (Number.isFinite(lon) && Number.isFinite(lat) ? [lon, lat] : null);
    return {
      number: slug(p.Site_Name) + (place ? ':' + place[0].toFixed(3) + ',' + place[1].toFixed(3) : ''),
      name: p.Site_Name, status: /^(yes|combined)/i.test(p.Production ?? '') ? 'Producer' : null,
      all: p.Commodity, at: place, commodities: fromText(p.Commodity), note: joined(sentence('Reference', p.Citation)),
    };
  });
  const known = newer.filter((r) => r.at && r.commodities.some((c) => c.name === FLUORITE));
  const older = industrial.map(({ p, at }) => ({
    number: slug(p.Commodity) + '-' + p.Number, name: p.Name, all: p.Commodity, at, commodities: fromText(p.Commodity),
    note: joined('The position was read off a map of 1:1,000,000 and can be kilometres out.', sentence('Reference', p.References)),
  })).filter((r) => !(r.at && known.some((k) => metresApart(k.at, r.at) <= NEVADA_MAP_M)));
  return [...newer, ...older];
}

// Radioactive places; what else they hold is in the description. The server gives no shapes, only coordinates in UTM zone 13.
function colorado(rows) {
  return rows.map(({ p, at }) => {
    const minerals = joined(p.MNZ, p.MNZ2, p.MNZ3);
    const placed = !at && Number.isFinite(p.X) && Number.isFinite(p.Y);
    if (placed && !/UTM Zone 13N/i.test(p.CoordSys ?? '')) throw new Error('stopped: Colorado gives coordinates in an unknown system, ' + p.CoordSys + '. Nothing was changed.');
    return {
      number: p.GenericPoi, name: p.Name, all: minerals, at: placed ? [p.X, p.Y] : at, srid: placed ? 26913 : 4326, commodities: fromText(minerals),
      note: joined(
        'The mineral is read from the description of a radioactive occurrence, not from a list of commodities.',
        /\b(uncertain|unlocatable|not included)\b/i.test(p.LCST ?? '') ? 'The position is uncertain.' : null, sentence('Development', joined(p.DVEL, p.DVEL2)?.slice(0, 200))
      ),
    };
  });
}

function newMexico(rows) {
  return rows.map(({ p, at }) => {
    const produced = /^none$/i.test(text(p.Commodities_produced) ?? 'none') ? null : text(p.Commodities_produced);
    const all = [produced, text(p.Commodities_Present_not_Produced)].filter(Boolean).join(', ');
    return { number: p.Mine_Id, name: p.Mine_Name, all, at, commodities: fromText(all), note: joined(sentence('Deposit type', p.Deposit_Type), sentence('Reference', p.Reference)) };
  });
}

function oregon(rows) {
  return rows.map(({ p, at }) => ({
    number: p.MILO_ID, name: p.SiteName, all: p.Commodity, at, commodities: fromText(p.Commodity), mrdsNumber: text(p.USGSID),
    note: joined(sentence('The source names the MRDS record', p.USGSID)),
  }));
}

const PLANS = {
  mines_usmin: {
    short: 'usmin', records: usmin,
    layers: [{ name: /^USMIN_deposits$/, fields: ['Site_ID', 'Ftr_ID', 'Ftr_Name', 'Ftr_Group', 'Ftr_Type', 'Commodity', 'Pt_Def', 'Ref_ID'] }],
  },
  mines_id: { short: 'id', records: idaho, layers: [{ name: /^Mines$/, fields: ['IGSID', 'NameList', 'CommodityList', 'Placer', 'Producer'] }] },
  mines_ut: {
    short: 'ut', records: utah, numberFromPlace: true,
    layers: [{ fields: ['SITE_NAME', 'SYNONYM', 'COMMODITY', 'MAJOR', 'MINOR', 'OCCURRENCE', 'STATUS', 'ORE_MINERALS', 'UTM_E_NAD83', 'UTM_N_NAD83'] }],
  },
  mines_wy: {
    short: 'wy', records: wyoming,
    layers: [{
      fields: ['Site_ID', 'Site_Name_Primary', 'Site_Name_Secondary', 'Site_Designation', 'Com_Group', 'Com_Group__Add', 'Com_Desc', 'CS_REE', 'CS_Phos',
        'CS_OtherIndusMin', 'Other_Commodities', 'Major_Minerals', 'Minor_Minerals_Elements', 'Site_Desc'],
    }],
  },
  mines_wa: {
    short: 'wa', records: washington,
    layers: [
      { name: /^Nonmetallic Mineral Locations$/, fields: ['SITE_ID', 'SITE_NAME', 'MINERAL', 'LOCATION_ACCURACY', 'SITE_DESCRIPTION'] },
      ...[/^Gold and Silver Locations$/, /^Metallic Mineral Locations$/].map((name) => (
        { name, fields: ['SITE_ID', 'SITE_NAME', 'ALTERNATE_NAMES', 'PRIMARY_COMMODITY', 'COMMODITIES', 'ORE_MINERALS', 'LOCATION_ACCURACY'] })),
    ],
  },
  mines_mt: { short: 'mt', records: montana, layers: [{ name: /^AIMMasterSites_Commodity$/, fields: ['AimId', 'Name', 'AltName', 'MRDS', 'PropType', 'commodity'] }] },
  mines_nv: {
    short: 'nv', records: nevada, numberFromPlace: true,
    layers: [
      { path: '/CriticalMinerals/MapServer/0', fields: ['Commodity', 'Site_Name', 'Production', 'Citation', 'Latitude', 'Longitude', 'Latitude__WGS84_', 'Longitude__WGS84_'] },
      { path: '/IndustrialMinerals/MapServer/0', fields: ['Commodity', 'Number', 'Name', 'References'] },
    ],
  },
  mines_co: { short: 'co', records: colorado, layers: [{ fields: ['GenericPoi', 'Name', 'LCST', 'DVEL', 'DVEL2', 'MNZ', 'MNZ2', 'MNZ3', 'X', 'Y', 'CoordSys'] }] },
  mines_nm: {
    short: 'nm', records: newMexico,
    layers: [{ name: /^REE_Mine Events$/, fields: ['Mine_Id', 'Mine_Name', 'Commodities_produced', 'Commodities_Present_not_Produced', 'Deposit_Type', 'Reference'] }],
  },
  mines_or: { short: 'or', records: oregon, layers: [{ fields: ['MILO_ID', 'SiteName', 'Commodity', 'USGSID'] }] },
};
const SOURCES = Object.keys(PLANS);

// ---------------------------------------------------------------- repeats

// Names that only say what a place is; mrds.js holds the rules for all other names.
const ONLY_KIND = '^((the|a|an|old|small|numerous|several|two|three|four|five|six|collapsed|covered|reclaimed|vein|sample|samples|cu|carbonatite|carbonitite|phosphate|'
  + 'titanium|iron|fluorite|fluorspar|fluorine|rare|earth|thorium|uranium|pegmatite|airborne|anomaly|area|adits?|shafts?|prospects?|claims?|deposits?|occurrences?|mines?|quarry|pits?)( |$))+$';

const SAME_POINT_M = 50;

// Marks each record from another source than MRDS that repeats an earlier one, so that a mine counts once per commodity.
// MRDS comes first, then USMIN, then the states. A repeat points to a record that is itself none.
// Call it in the transaction that changed the records.
async function markMineRepeats(db) {
  const setting = async (key) => Number(await getSetting(db, key));
  const [exact, similar, same, sameName] = [await setting('mrds_duplicate_m'), await setting('mrds_similar_m'), await setting('mines_same_m'), await setting('mines_same_name_m')];
  // Tables rather than one query, so that the names are read of these few records only.
  await db.query('DROP TABLE IF EXISTS pg_temp.near_mine, pg_temp.near_site');
  await db.query(
    `CREATE TEMP TABLE near_mine AS
     SELECT a.dep_id AS a, b.dep_id AS b, a.source_code <> b.source_code AS other, false AS numbered, ST_Distance(a.geom::geography, b.geom::geography) AS metres
       FROM geo.mrds a JOIN geo.mrds b ON a.dep_id <> b.dep_id AND NOT b.is_district
            AND b.geom && ST_Expand(a.geom, $1::float8 / (111000 * cos(radians(ST_Y(a.geom)))) * 1.01, $1::float8 / 111000 * 1.01)
      WHERE a.source_code <> 'usgs_mrds'
     UNION ALL
     SELECT a.dep_id, b.dep_id, true, true, ST_Distance(a.geom::geography, b.geom::geography)
       FROM geo.mrds a JOIN geo.mrds b ON b.dep_id = a.mrds_number AND b.source_code = 'usgs_mrds' AND NOT b.is_district
      WHERE a.source_code <> 'usgs_mrds'`,
    [Math.max(exact, similar, same, sameName)]
  );
  await db.query('CREATE TEMP TABLE near_site AS SELECT * FROM geo.mrds WHERE dep_id IN (SELECT a FROM near_mine UNION SELECT b FROM near_mine)');
  await db.query('ANALYZE near_mine');
  await db.query('ANALYZE near_site');
  const pairs = (await db.query(
    `WITH ${usableNames('near_site')}
     SELECT DISTINCT ON (a, b) * FROM (
       SELECT n.a, n.b, n.metres, coalesce(x.name !~ $6, false) AS named, CASE
                WHEN n.numbered THEN 0
                WHEN x.stem = y.stem AND x.name !~ $6 AND n.metres <= CASE WHEN x.name = y.name THEN $3::float8 ELSE $4 END THEN 1
                WHEN n.other AND EXISTS (
                     SELECT 1 FROM geo.mrds_commodity c JOIN geo.mrds_commodity d ON d.name = c.name AND d.counts
                      WHERE c.dep_id = n.a AND d.dep_id = n.b AND c.counts)
                  THEN CASE WHEN n.metres <= $5 THEN 2 WHEN x.name = y.name AND x.name !~ $6 AND n.metres <= $7 THEN 3 END END AS reason
         FROM near_mine n LEFT JOIN usable x ON x.dep_id = n.a LEFT JOIN usable y ON y.dep_id = n.b) AS p
      WHERE reason IS NOT NULL ORDER BY a, b, reason`,
    [GENERIC, ADDED, exact, similar, same, ONLY_KIND, sameName]
  )).rows;
  await db.query('DROP TABLE near_mine, near_site');

  const mines = (await db.query(
    `SELECT m.dep_id, m.source_code AS source, coalesce(array_agg(c.name) FILTER (WHERE c.counts), '{}') AS counted
       FROM geo.mrds m LEFT JOIN geo.mrds_commodity c USING (dep_id) WHERE m.source_code <> 'usgs_mrds'
      GROUP BY m.dep_id, m.source_code ORDER BY m.source_code <> 'mines_usmin', m.source_code, m.dep_id COLLATE "C"`
  )).rows;
  const roots = new Map(); // each record already settled, and the one that stands for its mine
  const counted = new Map(); // what already counts for that mine
  const add = (root, name) => counted.set(root, (counted.get(root) ?? new Set()).add(name));
  const mrds = (await db.query(
    `SELECT m.dep_id, coalesce(m.duplicate_of, m.dep_id) AS root, coalesce(array_agg(c.name) FILTER (WHERE c.counts), '{}') AS counted
       FROM geo.mrds m LEFT JOIN geo.mrds_commodity c ON c.dep_id = m.dep_id AND c.name = ANY ($1)
      WHERE m.source_code = 'usgs_mrds' AND NOT m.is_district GROUP BY m.dep_id`,
    [Object.keys(CODES)]
  )).rows;
  for (const m of mrds) {
    roots.set(m.dep_id, m.root);
    m.counted.forEach((name) => add(m.root, name));
  }
  const near = new Map(mines.map((m) => [m.dep_id, []]));
  for (const p of pairs) near.get(p.a).push(p);
  const sourceOf = new Map(mines.map((m) => [m.dep_id, m.source]));
  const named = new Map(); // per source and record: the pairs in which that source has it by name, however far
  for (const p of pairs) {
    if (p.reason === 2) continue;
    const key = sourceOf.get(p.a) + ' ' + p.b;
    named.set(key, [...(named.get(key) ?? []), p]);
  }
  const rivals = (p) => (named.get(sourceOf.get(p.a) + ' ' + p.b) ?? []).filter((q) => q.a !== p.a);
  // A source that has the mine by name lists its neighbours as other places. A name kilometres off means the nearest record of that name only.
  const holds = (p) => (p.reason === 2 ? !p.named || p.metres <= SAME_POINT_M || rivals(p).length === 0
    : p.reason === 3 ? !rivals(p).some((q) => q.metres < p.metres) : true);

  const repeats = [];
  for (const mine of mines) {
    // A mine that already counts for the same commodity comes first: pointing to another would count this one again beside it.
    const best = near.get(mine.dep_id).filter((p) => roots.has(p.b) && holds(p)).map((p) => {
      const root = roots.get(p.b);
      return { ...p, root, shared: mine.counted.filter((name) => counted.get(root)?.has(name)).length, order: near.has(root) ? 1 : 0 };
    }).sort((x, y) => y.shared - x.shared || x.reason - y.reason || x.order - y.order || x.metres - y.metres || (x.root < y.root ? -1 : 1))[0];
    const root = best ? best.root : mine.dep_id;
    if (best) repeats.push({ dep_id: mine.dep_id, root });
    roots.set(mine.dep_id, root);
    mine.counted.forEach((name) => add(root, name));
  }
  await db.query(
    `UPDATE geo.mrds m SET duplicate_of = r.root
       FROM geo.mrds x LEFT JOIN jsonb_to_recordset($1::jsonb) AS r (dep_id text, root text) USING (dep_id)
      WHERE x.dep_id = m.dep_id AND m.source_code <> 'usgs_mrds' AND m.duplicate_of IS DISTINCT FROM r.root`,
    [JSON.stringify(repeats)]
  );
  return repeats.length;
}

// ---------------------------------------------------------------- the sync

async function readLayers(arcgis, plan, url, { onStart, onRead }) {
  const layers = [];
  for (const layer of plan.layers) {
    const address = layer.name ? await arcgis.findLayer(url, layer.name) : url + (layer.path ?? '');
    layers.push({ address, fields: layer.fields, counted: await arcgis.count(address) });
  }
  await onStart(layers.reduce((sum, l) => sum + l.counted, 0));
  const read = [];
  for (const { address, fields, counted } of layers) {
    const rows = [];
    const r = await arcgis.readLayer(address, {
      fields, pageSize: PAGE, geometryPrecision: 6,
      onPage: async (features) => {
        for (const f of features) {
          const at = f.geometry?.coordinates;
          rows.push({ p: f.properties, at: Array.isArray(at) && at.slice(0, 2).every(Number.isFinite) ? at.slice(0, 2) : null });
        }
        await onRead(features.length);
      },
    });
    const missing = Math.max(r.vanished.length, r.expected - r.read, counted - r.read);
    if (missing > 0) throw new Error('stopped: ' + say(missing) + ' of ' + say(Math.max(counted, r.expected)) + ' listed records could not be read. Nothing was changed.');
    read.push(rows);
  }
  return read;
}

// Every record needs a number that stays the same between loads. Where it is made from name and place, a second one gets a count behind it.
function numbered(records, plan) {
  const seen = new Map();
  for (const r of records) {
    const number = text(r.number);
    if (number === null) throw new Error('stopped: a record has no number of its own (' + (text(r.name) ?? 'unnamed') + '). Nothing was changed.');
    const times = (seen.get(number) ?? 0) + 1;
    seen.set(number, times);
    if (times > 1 && !plan.numberFromPlace) throw new Error('stopped: the number ' + number + ' is used by more than one record. Nothing was changed.');
    r.dep_id = plan.short + ':' + number + (times > 1 ? '#' + times : '');
  }
  return records;
}

const placed = ({ at, srid = 4326 }) => at !== null && at !== undefined && (srid !== 4326 || (at[0] >= -180 && at[0] < 0 && at[1] > 0 && at[1] <= 90));

function syncMines(code) {
  const plan = PLANS[code];
  if (!plan) throw new Error('no such source of mine records: ' + code);
  return (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, code, async (source, runId, { finish, progress }) => {
    if ((await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n === 0) {
      throw new Error('load the state boundaries first: npm run sync -- states');
    }
    const states = await coveredStates(db);
    let done = 0;
    let expected = 0;
    const layers = await readLayers(arcgis, plan, source.url, {
      onStart: async (n) => { expected = n; await stopIfShrunk(db, code, n); await progress(0, n); },
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    const wanted = numbered(plan.records(...layers).filter((r) => r.commodities.length > 0), plan);
    const usable = wanted.filter(placed);

    await db.query('DROP TABLE IF EXISTS pg_temp.stage_mine');
    await db.query(
      `CREATE TEMP TABLE stage_mine (dep_id text, site_name text, dev_status text, url text, all_commodities text, note text,
              mrds_number text, state text, commodities jsonb, geom geometry(Point, 4326))`
    );
    await db.query(
      `INSERT INTO stage_mine (dep_id, site_name, dev_status, url, all_commodities, note, mrds_number, commodities, geom)
       SELECT dep_id, name, status, url, all_commodities, note, mrds_number, commodities, ST_Transform(ST_SetSRID(ST_MakePoint(x, y), srid), 4326)
         FROM jsonb_to_recordset($1::jsonb) AS t (dep_id text, name text, status text, url text, all_commodities text, note text,
              mrds_number text, commodities jsonb, x float8, y float8, srid integer)`,
      [JSON.stringify(usable.map((r) => ({
        dep_id: r.dep_id, name: text(r.name), status: text(r.status), url: text(r.url), all_commodities: text(r.all), note: text(r.note), mrds_number: r.mrdsNumber ?? null,
        commodities: r.commodities.map((c, i) => ({ line: i + 1, name: c.name, code: CODES[c.name], importance: c.importance ?? 'Unknown', why_not: c.whyNot ?? null })),
        x: r.at[0], y: r.at[1], srid: r.srid ?? 4326,
      }))).replaceAll('\\u0000', '')]
    );
    await cutToStates(db, 'stage_mine', states, await nearStates(db));

    const result = await inTransaction(db, async () => {
      const before = (await db.query('SELECT count(*)::int AS n FROM geo.mrds WHERE source_code = $1', [code])).rows[0].n;
      const kept = (await db.query('SELECT count(*)::int AS n FROM stage_mine')).rows[0].n;
      if (kept === 0) throw new Error('stopped: no record of rare earths or fluorite was found in the covered states. Nothing was changed.');
      // The source can be complete and still write its commodities in a new way.
      if (kept < before / 2) throw new Error('stopped: only ' + say(kept) + ' records of rare earths or fluorite were found, against ' + say(before) + ' in the last sync. Nothing was changed.');
      // Deleted, not truncated, so that the map can go on reading.
      await db.query('DELETE FROM geo.mrds WHERE source_code = $1', [code]);
      await db.query(
        `INSERT INTO geo.mrds (dep_id, site_name, dev_status, state, url, source_code, all_commodities, note, mrds_number, geom)
         SELECT dep_id, site_name, dev_status, state, url, $1, all_commodities, note, mrds_number, geom FROM stage_mine`,
        [code]
      );
      await db.query(
        `INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance, counts, why_not)
         SELECT s.dep_id, c.line, c.name, c.code, c.importance, c.why_not IS NULL, c.why_not
           FROM stage_mine s CROSS JOIN LATERAL jsonb_to_recordset(s.commodities) AS c (line integer, name text, code text, importance text, why_not text)`
      );
      await markMineRepeats(db);
      const t = (await db.query(
        `SELECT count(*) FILTER (WHERE c.name = $2)::int AS ree, count(*) FILTER (WHERE c.name = $3)::int AS fluorite,
                count(DISTINCT m.dep_id) FILTER (WHERE m.duplicate_of IS NOT NULL)::int AS repeats, count(DISTINCT m.dep_id) FILTER (WHERE NOT c.counts)::int AS shown
           FROM geo.mrds m JOIN geo.mrds_commodity c USING (dep_id) WHERE m.source_code = $1`,
        [code, REE, FLUORITE]
      )).rows[0];
      const lost = wanted.length - usable.length;
      const merged = {
        read: done, new: Math.max(kept - before, 0),
        message: say(kept) + ' records kept: ' + say(t.ree) + ' of rare earths and ' + say(t.fluorite) + ' of fluorite or fluorine. ' +
          say(t.repeats) + ' repeat a mine already recorded and ' + say(t.shown) + ' are shown but not counted.',
        warnings: lost > 0 ? [say(lost) + (lost === 1 ? ' record of them has' : ' records of them have') + ' no usable position and cannot be mapped.'] : [],
      };
      await finish(merged);
      return merged;
    });
    await db.query('DROP TABLE stage_mine').catch(() => {});
    await db.query('ANALYZE geo.mrds').catch(() => {});
    await db.query('ANALYZE geo.mrds_commodity').catch(() => {});
    return result;
  });
}

module.exports = { SOURCES, syncMines, markMineRepeats };
