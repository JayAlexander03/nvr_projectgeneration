// Copies the mine records of the USGS (USMIN) and the state surveys into
// geo.mrds, beside the MRDS records.
//
// Each source is read whole and picked over here, not at the source: the
// commodities are free text there, and a search for "fluor" or "RE" on a server
// also finds fluorescent and rhenium. The words are in mine-minerals.js.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');
const { stopIfShrunk, coveredStates } = require('./stage');
const { usableNames, cutToStates, nearStates, GENERIC, ADDED } = require('./mrds');
const { NAME, UTAH, WYOMING, fromText, names, spellOut, workingsMinerals, held, isPhosphate } = require('./mine-minerals');
const { createDownloader } = require('../download');
const { readSheet } = require('../xlsx');

const PAGE = 1000; // the most every one of these servers sends at once
const NEVADA_MAP_M = 10000;

const text = (value) => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());
const joined = (...parts) => parts.map(text).filter(Boolean).join(' ') || null;
const sentence = (label, value) => (text(value) ? label + ': ' + text(value).replace(/\.+$/, '') + '.' : null);
const say = (n) => Number(n).toLocaleString('en-US');

// Whether a record is a lode or a placer, from texts that say so. Null when none does.
const VEIN = /\b(lodes?|veins?|veinlets?|shear zones?)\b/i;
// An old beach turned to sandstone is solid rock, though the lists call it a placer.
const OLD_BEACH = /\bbeach[- ]placer sandstones?\b/gi;
const kindOf = (...texts) => {
  const all = texts.map(text).filter(Boolean).join(' ; ').replace(OLD_BEACH, '');
  const placer = /\b(placers?|plcr|dredg\w*)\b/i.test(all);
  return placer && VEIN.test(all) ? 'both' : placer ? 'placer' : VEIN.test(all) ? 'lode' : null;
};
// A name such as Vein Mountain says nothing; one with Lode or Placer in it does.
const kindByName = (name) => { const kind = kindOf(name); return kind === 'placer' || /\blodes?\b/i.test(name ?? '') ? kind : null; };
// The heavy minerals of black sand. The geologist does not count such rare earths of Idaho's list, and the others lie in the same sand.
const BLACK_SAND = ['ree', 'th', 'ti', 'zr', 'hf', 'nb', 'ta', 'garnet'];

// ---------------------------------------------------------------- the sources
//
// `layers`: the layers read, found by name or, without one, the address itself.
// `records(rows, ...)`: gets the rows of each layer as { p: fields, at: [lon, lat] or null }
// and gives { number, name, otherNames, status, commodities, all, kind, note, at, srid, mrdsNumber, sameAs, url }.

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

// Of several points of one place, the one nearest to all others, and how far the farthest is from it. `rank` puts some before others.
function middleOf(points, id, rank = () => 0) {
  const placed = points.filter((r) => r.at);
  const kept = placed.length > 0 ? placed : points;
  const total = (r) => (r.at ? kept.reduce((sum, o) => sum + metresApart(r.at, o.at), 0) : 0);
  const lead = kept.map((r) => ({ r, rank: rank(r), total: total(r) })).sort((a, b) => a.rank - b.rank || a.total - b.total || String(a.r.p[id]).localeCompare(String(b.r.p[id])))[0].r;
  return { lead, farthest: lead.at ? Math.max(...kept.map((r) => metresApart(lead.at, r.at))) : 0 };
}
const farOff = (metres) => (metres >= 1000 ? `, the farthest ${(metres / 1000).toFixed(1)} km away.` : '.');

// One record per deposit; an occurrence stands for it before a mine feature does.
function usmin(rows) {
  const sites = byKey(rows.filter((r) => r.p.Ftr_Group !== 'Mineral Region'), (p) => p.Site_ID);
  return [...sites].map(([number, points]) => {
    const all = [...new Set(points.flatMap((r) => (r.p.Commodity ?? '').split(';')).map(text).filter(Boolean))].join('; ');
    const { lead, farthest } = middleOf(points, 'Ftr_ID', (r) => (r.p.Ftr_Group === 'Mineral Occurrence' ? 0 : 1));
    return {
      number, all, at: lead.at, commodities: fromText(all),
      name: text((lead.p.Ftr_Name ?? '').split(',')[0]), status: lead.p.Ftr_Type, kind: kindOf(...points.flatMap((r) => [r.p.Ftr_Type, r.p.Ftr_Name].filter((t) => /placer/i.test(t ?? '')))),
      note: joined(
        points.length > 1 ? `One of ${points.length} points the USGS gives for this deposit` + farOff(farthest) : null,
        sentence('Position', lead.p.Pt_Def), sentence('Reference', lead.p.Ref_ID)
      ),
    };
  });
}

function idaho(rows) {
  return rows.map(({ p, at }) => {
    const [name, ...others] = (p.NameList ?? '').split(',').map(text).filter(Boolean);
    // The survey's own flag misses some that it calls placers or black sand. A further name proves nothing: one of the seven of the Thompson Creek pit is Thorpe Placer.
    const placer = p.Placer === 1 || /\bblack sands?\b/i.test(p.CommodityList ?? '') || /\bplacers?\b/i.test(name ?? '');
    return {
      number: p.IGSID, name, status: p.Producer === 1 ? 'Producer' : null, all: p.CommodityList, at, kind: placer ? 'placer' : null,
      commodities: fromText(p.CommodityList).map((c) => (placer && BLACK_SAND.includes(c.mineral) ? { ...c, whyNot: 'placer' } : c)),
      note: sentence('Also called', others.join(', ')),
    };
  });
}

// Utah gives codes with spaces between them: REE is rare earths, RE is rhenium. It has no number of its own, so the place stands for it.
function utah(rows) {
  const codes = (value) => (value ?? '').split(/[\s,;]+/);
  return rows.map(({ p, at }) => {
    const has = (field, mineral) => codes(p[field]).some((c) => UTAH[mineral].includes(c));
    const phosphate = codes(p.COMMODITY).includes('P');
    return {
      number: p.UTM_E_NAD83 && p.UTM_N_NAD83 ? p.UTM_E_NAD83 + '-' + p.UTM_N_NAD83 : slug(p.SITE_NAME),
      name: p.SITE_NAME, status: p.STATUS, all: p.COMMODITY, at, kind: kindOf(/fossil/i.test(p.DEP_TYPE ?? '') && /sandstone/i.test(p.HR_TYPE ?? '') ? null : p.DEP_TYPE),
      commodities: Object.keys(UTAH).filter((mineral) => has('COMMODITY', mineral)).map((mineral) => held(mineral, {
        whyNot: mineral === 'f' && phosphate ? 'phosphate' : null,
        importance: has('MAJOR', mineral) ? 'Primary' : has('MINOR', mineral) ? 'Secondary' : has('OCCURRENCE', mineral) ? 'Tertiary' : 'Unknown',
      })),
      note: joined(sentence('Also called', p.SYNONYM), sentence('Ore minerals', p.ORE_MINERALS)),
      geology: utahGeology(p),
    };
  });
}

// What Utah says of the geology of a mine, for the reader only. It writes in capitals, with semicolons for commas.
const UTAH_MODEL = /^\d+[A-Z]*(?:\.\d+)? +/; // the number of a deposit model of the USGS before its name
function utahGeology(p) {
  // No production is worth telling; no alteration on record is not.
  const told = (value, none = false) => { const t = text(value); return t === null || /^(unknown|undetermined|und|unf|n\/?a)\.?$/i.test(t) || (!none && /^none\.?$/i.test(t)) ? null : t.charAt(0).toUpperCase() + t.slice(1).toLowerCase(); };
  const both = (...values) => [...new Set(values.map((v) => told(v)).filter(Boolean))].join(', ') || null;
  return joined(
    sentence('Deposit model', told(text(p.DEP_MODEL)?.replace(UTAH_MODEL, ''))), sentence('Form', told(p.DEP_FORM)), sentence('Host rock', both(p.HR_FORMATION, p.HR_TYPE)),
    sentence('Alteration', told(p.ALTERATION)), sentence('Structure', told(p.LOCAL_STRUCTURE)), sentence('Ore controlled by', told(p.ORE_CONTROL)),
    sentence('Strike and dip', [p.STRIKE, p.DIP].map(text).filter(Boolean).join(', ')), sentence('Intrusion or volcanic rock', both(p.IGNEOUS_NAME, p.IGNEOUS_TYPE)), sentence('Other minerals', told(p.NON_ORE_MINERALS)),
    sentence('Size of the deposit', told(p.DEP_SIZE)), sentence('Production', [...new Set([told(p.PRODUCTION, true), told(p.PRODUCT_COM)].filter(Boolean))].join(', ') || null), sentence('Workings', told(p.WORKINGS, true)),
    sentence('Depth of workings', Number(p.WORK_DEPTH_FT) > 0 ? text(p.WORK_DEPTH_FT) + ' feet' : null), sentence('Remarks', told(p.GEOLOGY_COM))
  );
}

// Wyoming marks each commodity with a code it does not explain. T stands on ordinary amounts in analyses
// of a gold mine, iron prospects and shale, so it is taken for a trace and does not count.
const WYOMING_CODES = [...Object.values(WYOMING).flat(), 'CS_Aggregate'];
const isGravel = (p) => /gravel|\bs ?(?:&|and) ?g\b|\bsand\b|alluvium/i.test([p.Host_Rock_1_Type, p.Site_Name_Primary].map(text).join(' '));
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
    const p = list.length === 1 ? first : { ...first, ...Object.fromEntries(['Com_Desc', 'CS_Phos', 'CS_OtherIndusMin', 'Other_Commodities',
      'Major_Minerals', 'Minor_Minerals_Elements', 'Claim_Info', 'Mine_Type'].map((field) => [field, lines(list, field)])),
      ...Object.fromEntries(WYOMING_CODES.map((field) => [field, list.map((o) => text(o[field])).filter(Boolean).sort((a, b) => (a === 'T') - (b === 'T'))[0]])) };
    const listed = new Set(fromText(spellOut(p.Other_Commodities)).map((c) => c.mineral));
    // The description names what surrounds the ore too, so only rare earths, which it names seldom, are read from it.
    if (names(p.Com_Desc, 'ree')) listed.add('ree');
    const minerals = [p.Major_Minerals, p.Minor_Minerals_Elements].map(text).filter(Boolean).join('; ');
    const aggregate = isGravel(p) ? 'sandgravel' : 'stone';
    const coded = (mineral) => [...(WYOMING[mineral] ?? []), ...(mineral === aggregate ? ['CS_Aggregate'] : [])].map((field) => text(p[field])).filter(Boolean);
    const commodities = Object.keys(NAME).filter((mineral) => mineral !== 'f' && (listed.has(mineral) || coded(mineral).length > 0))
      .map((mineral) => held(mineral, coded(mineral).length > 0 && coded(mineral).every((c) => c === 'T') ? { whyNot: 'trace' } : {}));
    const traces = commodities.filter((c) => c.whyNot === 'trace').map((c) => NAME[c.mineral]);
    // Fluorite is often only what surrounds the ore: it counts where the survey codes an industrial mineral, or names the place after it.
    if ((text(p.CS_OtherIndusMin) && names(minerals, 'f')) || names(p.Site_Name_Primary, 'f')) {
      commodities.push(held('f', { whyNot: text(p.CS_Phos) ? 'phosphate' : null }));
    }
    return {
      number: p.Site_ID, name: p.Site_Name_Primary, status: p.Site_Designation, at, commodities, kind: kindOf(p.Claim_Info, p.Mine_Type),
      all: commodities.length > 0 ? commodities.map((c) => NAME[c.mineral]).join(', ') : null,
      note: joined(
        traces.length > 0 ? traces.join(', ') + (traces.length > 1 ? ' are' : ' is') + ' coded T, probably a trace.' : null,
        list.length > 1 ? 'Samples of one place: ' + lines(list, 'Site_Name_Primary') + '.' : null,
        /\bapprox/i.test(p.Site_Desc ?? '') ? 'The position is approximate.' : null,
        sentence('Also called', p.Site_Name_Secondary), sentence('Minerals', minerals)
      ),
    };
  });
}

// The nonmetallic list numbers its records apart from the two metallic ones. Its "plutonium" is platinum: the ore minerals beside it say so.
function washington(nonmetallic, gold, metallic) {
  const platinum = (value) => value?.replace(/plutonium/gi, 'platinum');
  const metal = ({ p, at }) => ({
    number: p.SITE_ID, name: p.SITE_NAME, all: p.COMMODITIES, at, kind: kindOf(p.ALTERNATE_NAMES),
    commodities: fromText(platinum(p.COMMODITIES)).map((c) => ({ ...c, importance: names(platinum(p.PRIMARY_COMMODITY), c.mineral) ? 'Primary' : 'Unknown' })),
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
      number, name: p.Name, all, at, commodities: fromText(all), mrdsNumber: text(p.MRDS), kind: kindOf(p.PropType),
      note: joined(sentence('Also called', p.AltName), sentence('The source names the MRDS record', p.MRDS)),
    };
  });
}

// Nevada lists samples of ordinary ground beside its lithium and rubidium deposits: a few tens of parts per million.
const isSample = (p) => /^sample site\b/i.test(p.Site_Name ?? '') || (/^lithium/i.test(p.Commodity ?? '') && /^no$/i.test(p.Production ?? '') && /^no$/i.test(p.Resource ?? ''));
// Its older map writes barite as Ba. The other short codes are not explained and are left out.
const NEVADA_OLD = { Ba: 'barite' };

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
      all: p.Commodity, at: place, note: joined(sentence('Reference', p.Citation)),
      commodities: fromText(spellOut(p.Commodity)).map((c) => (isSample(p) ? { ...c, whyNot: 'sample' } : c)),
    };
  });
  const known = (at, code) => newer.some((r) => r.at && r.commodities.some((c) => c.mineral === code) && metresApart(r.at, at) <= NEVADA_MAP_M);
  const older = industrial.map(({ p, at }) => ({
    number: slug(p.Commodity) + '-' + p.Number, name: p.Name, all: p.Commodity, at, commodities: fromText(NEVADA_OLD[text(p.Commodity)] ?? p.Commodity).filter((c) => !(at && known(at, c.mineral))),
    note: joined('The position was read off a map of 1:1,000,000 and can be kilometres out.', sentence('Reference', p.References)),
  }));
  return [...newer, ...older];
}

// Radioactive places; what they hold is in the description, which names what surrounds the ore too: only these are read from it.
const COLORADO = ['u', 'th', 'v', 'ree', 'f'];
// The server gives no shapes, only coordinates in UTM zone 13.
function colorado(rows) {
  return rows.map(({ p, at }) => {
    const minerals = joined(p.MNZ, p.MNZ2, p.MNZ3);
    const placed = !at && Number.isFinite(p.X) && Number.isFinite(p.Y);
    if (placed && !/UTM Zone 13N/i.test(p.CoordSys ?? '')) throw new Error('stopped: Colorado gives coordinates in an unknown system, ' + p.CoordSys + '. Nothing was changed.');
    return {
      number: p.GenericPoi, name: p.Name, all: minerals, at: placed ? [p.X, p.Y] : at, srid: placed ? 26913 : 4326, commodities: fromText(minerals, COLORADO),
      note: joined(
        'The mineral is read from the description of a radioactive occurrence, not from a list of commodities.',
        /\b(uncertain|unlocatable|not included)\b/i.test(p.LCST ?? '') ? 'The position is uncertain.' : null, sentence('Development', joined(p.DVEL, p.DVEL2)?.slice(0, 200))
      ),
    };
  });
}

// The four uranium layers repeat some mines and have other columns than the rare earths one.
function newMexico(rareEarths, ...uranium) {
  const record = (number, name, at, produced, present, deposit, reference) => {
    const all = [/^none$/i.test(text(produced) ?? 'none') ? null : text(produced), text(present)].filter(Boolean).join(', ');
    return { number, name, all, at, kind: kindOf(deposit), commodities: fromText(spellOut(all)), note: joined(sentence('Deposit type', deposit), sentence('Reference', reference)) };
  };
  const mines = new Map(rareEarths.map(({ p, at }) => [text(p.Mine_Id), record(p.Mine_Id, p.Mine_Name, at, p.Commodities_produced, p.Commodities_Present_not_Produced, p.Deposit_Type, p.Reference)]));
  for (const { p, at } of uranium.flat()) {
    const id = text(p.Mine_id);
    const named = [p.Commoditie, p.Commodit_1].map(text).filter(Boolean);
    // Where the layer is one of uranium and the row names nothing, the layer says what it is.
    const found = record(p.Mine_id, p.Mine_name, at, null, named.length > 0 ? named.join(', ') : p.Commodity_, p.Type_of_de, null);
    if (!mines.has(id)) mines.set(id, found);
    else {
      const first = mines.get(id);
      first.commodities.push(...found.commodities.filter((c) => !first.commodities.some((o) => o.mineral === c.mineral)));
      if (found.all && !(first.all ?? '').includes(found.all)) first.all = [first.all, found.all].filter(Boolean).join(', ');
    }
  }
  return [...mines.values()];
}

// Gold, silver and the metals beside them, as signs; the longest lists are cut off, and a last Z was Zn. No number: name and place stand for it.
// A point for a group whose deposits are listed one by one adds no mine to them.
const NEVADA_GROUP_M = 2000;
const isGroup = (p) => /\(see individual/i.test(joined(p.DEPOSIT, p.MINE) ?? '');
// The longest texts are cut off by the source, often within a number.
const uncut = (value, limit) => (text(value)?.length >= limit ? text(value).replace(/[;,]\s(?:(?![;,]\s).)*$/, '') + ' ... (cut off in the source)' : value);
function nevadaGold(rows) {
  const single = rows.filter((r) => r.at && !isGroup(r.p));
  return rows.map(({ p, at }) => {
    const group = isGroup(p) && at && single.some((r) => metresApart(r.at, at) <= NEVADA_GROUP_M);
    const main = fromText(spellOut(p.COM_MAJOR));
    const others = fromText(spellOut(text(p.COM_OTHERS)?.replace(/,\s*Z$/, ', Zn'))).filter((c) => !main.some((m) => m.mineral === c.mineral));
    const deposit = text(p.DEPOSIT?.replace(/\s*\(see individual.*$/i, '')); // a word on the list itself, not part of the name
    const name = text(p.MINE) ?? deposit;
    return {
      number: slug(joined(p.DEPOSIT, p.MINE)) + (at ? ':' + at[0].toFixed(3) + ',' + at[1].toFixed(3) : ''),
      name, otherNames: [deposit], status: p.STATUS, all: joined(p.COM_MAJOR, p.COM_OTHERS)?.replace(/^(\S+) /, '$1, '), at, kind: kindOf(p.DEPOSIT_TY, p.MINE_TYPE),
      commodities: [...main.map((c) => ({ ...c, importance: 'Primary' })), ...others.map((c) => ({ ...c, importance: 'Secondary' }))].map((c) => (group ? { ...c, whyNot: 'group' } : c)),
      note: joined(group ? 'A point for a group of deposits that the list also gives one by one.' : null, sentence('Deposit', deposit === name ? null : deposit), sentence('Deposit type', text(p.DEPOSIT_TY)?.length >= 59 ? text(p.DEPOSIT_TY) + '... (cut off in the source)' : p.DEPOSIT_TY), sentence('Host rock', p.HOST_ROCK?.replace(/::/g, ', ')),
        sentence('Age', p.MIN_AGE), sentence('Reserves or resources as reported then', uncut(p.RESERVES_R, 228)), sentence('Production', uncut(p.PRODUCTION, 219))),
    };
  });
}

// An analysis counts from here on; the geologist can set it otherwise. Half the analyses of the list are under 180 ppm.
const URANIUM_PPM = 500;
const WYOMING_PLACES = { B: 'The position is known to the quarter-quarter.', C: 'The position is known to the quarter section.', D: 'The position is known to the section only.', F: 'The position is poorly known.' };
// A place it is unsure of is plotted once in every section it may lie in: one record, at the middle point. Most are also marked
// "(2 of 11)", but so are places that truly are two, which its remark on the position tells.
const isCopy = (p) => /^plotted in multiple sections/i.test(p.locationnotes ?? '') || (!text(p.locationnotes) && /^\s*\(\d+ of \d+\)/.test(p.occurrencenotes ?? ''));
function oncePerPlace(rows) {
  const marked = byKey(rows.filter(({ p }) => isCopy(p)), (p) => [p.name, p.plss, p.occurrencetype, p.chemicalanalysis_cuppm, p.radiometricanalysis_euppm].join('|'));
  return [...rows.filter(({ p }) => !isCopy(p)), ...[...marked.values()].map((copies) => {
    const { lead, farthest } = middleOf(copies, 'globalid');
    return copies.length === 1 ? lead : { ...lead, spread: 'The place is uncertain: the survey plots it at ' + copies.length + ' points' + farOff(farthest) };
  })];
}

// The in-situ sites, the mines and the occurrences of the uranium list. Its unverified places and mere counts of radioactivity are left out.
function wyomingUranium(inSitu, mines, occurrences) {
  const record = (letter, { p, at }, status, whyNot, ...notes) => {
    // The Phosphoria Formation holds other rock too, so it decides only where nothing else is said.
    const phosphate = isPhosphate(p.oredeposittype) || (letter === 'o' && !text(p.oredeposittype) && /^Phosphoria Formation$/.test(text(p.hostformations) ?? ''));
    const found = [held('u'), ...fromText(p.oreminerals).filter((c) => c.mineral !== 'u')].map((c) => ({ ...c, whyNot: phosphate ? 'phosphate' : whyNot }));
    // Marked on two mines of three without a figure, so it says little of how much there was.
    if (p.hasbyproductv2o5 === 'Y' && !found.some((c) => c.mineral === 'v')) found.push(held('v', { whyNot: 'trace' }));
    return {
      number: letter + String(p.globalid ?? '').replace(/[{}]/g, ''), name: p.name, otherNames: p.alternativename?.split('|'), status, at, commodities: text(p.globalid) ? found : [], all: found.map((c) => NAME[c.mineral]).join(', '),
      kind: kindOf(/^beach placer$/i.test(p.oredeposittype ?? '') ? null : p.oredeposittype), // an old beach, now sandstone
      note: joined(...notes, WYOMING_PLACES[p.locationconfidence?.[0]], sentence('Also called', p.alternativename?.replace(/ \| /g, ', ')), sentence('Deposit type', p.oredeposittype), sentence('Host rock', p.hostformations?.replace(/ \| /g, ', '))),
    };
  };
  return [
    ...inSitu.filter(({ p }) => p.facilitytype !== 'ISR plant').map((r) => record('i', r, r.p.status, null, r.p.facilitytype === 'ISR research operation' ? 'A test of in-situ recovery.' : 'An in-situ recovery site.')),
    ...mines.map((r) => record('m', r, r.p.status, null,
      r.p.totaloreproduced_tons > 0 ? 'Produced ' + say(Math.round(r.p.totaloreproduced_tons)) + ' tons of ore' + (r.p.avgproducedoregrade_percentu3o8 > 0 ? ' at ' + Number(r.p.avgproducedoregrade_percentu3o8.toFixed(3)) + '% U3O8.' : '.') : null,
      r.p.hasbyproductv2o5 === 'Y' ? 'The survey marks vanadium as a by-product, without an amount.' : null)),
    ...oncePerPlace(occurrences.filter(({ p }) => p.occurrencetype !== 'Unverified occurrence' && !/^\W*analys[ei]s\W*unverified/i.test(p.occurrencenotes ?? ''))).flatMap((r) => {
      const { occurrencetype: type, chemicalanalysis_cuppm: ppm, radiometricanalysis_euppm: radiometric } = r.p;
      const prospect = type === 'Prospect';
      if (!prospect && !(ppm > 0) && !(radiometric > 0)) return [];
      const enough = prospect || ppm >= URANIUM_PPM;
      return [record('o', r, prospect ? 'Prospect' : 'Occurrence', enough ? null : 'sample',
        ppm > 0 ? 'Chemical analysis: ' + say(ppm) + ' ppm uranium.' : radiometric > 0 ? 'Measured by its radiation only: ' + say(radiometric) + ' ppm uranium equivalent.' : null,
        r.p.isatdepth === 'Y' ? 'Found at depth.' : null, r.spread)];
    }),
  ];
}

// A trench or pit of a mine is listed beside it: "Rare Metals North Trench" is of Rare Metals.
const WORKING = /(\s+(north|south|east|west|upper|lower))?(\s+(shafts?|trench(es)?|pits?|quarry|adits?|cuts?|prospects?))+$/i;
// Three files of the same mines database, each a mineral: a mine in two of them is one record. Its number is that of the mine in
// mines_nm, and it names the MRDS records of the mine.
function newMexicoLists(...files) {
  return [...byKey(files.flat().filter(({ p }) => !/^mill$/i.test(p.Type_of_deposit)), (p) => p.Mine_id).values()].map((list) => {
    const { p } = list[0];
    // "? Cr" doubts what follows it, "Co,?" what stands before it.
    const all = [...new Set(list.flatMap((r) => [r.p.Commodities_produced, r.p.Commodities_present_not_produced]).map(text))].filter((t) => t && !/^none$/i.test(t)).join(', ').replace(/\s*[\r\n]+\s*/g, ', ').replace(/\s+/g, ' ').replace(/,\?/g, '?,').replace(/(^|,)\s*\?\s*(\w+)\??/g, '$1 $2?').trim();
    if (!/^(NAD27)?$/i.test(p.Coor_system)) throw new Error('stopped: New Mexico gives coordinates in an unknown system, ' + p.Coor_system + '. Nothing was changed.');
    const kind = kindOf(p.Type_of_deposit);
    return {
      number: p.Mine_id, name: /^unknown$/i.test(p.Mine_name) ? null : p.Mine_name, status: p.Operating_status, all, kind,
      otherNames: [text(p.Mine_name)?.replace(WORKING, '')], sameAs: ['nm:' + p.Mine_id, ...(p.USGS_Deposit_Id_number.match(/\b\d{8}\b/g) ?? [])],
      at: text(p.Lat_DD) && text(p.Long_DD) ? [Number(p.Long_DD), Number(p.Lat_DD)] : null, srid: 4267,
      commodities: fromText(spellOut(all)).map((c) => (kind === 'placer' && BLACK_SAND.includes(c.mineral) ? { ...c, whyNot: 'placer' } : c)),
      note: joined(/^est/i.test(p.Location_assurrance) ? 'The position is an estimate.' : null, sentence('Deposit type', p.Type_of_deposit), sentence('Host rock', p.Host_formation), sentence('Workings', p.Development), sentence('Reference', p.References)),
    };
  });
}

// Every adit, shaft and pit found on National Forest: one record per area, which is what the survey names. Its gravel pits and quarries are no evidence.
const QUARRIED = ['sandgravel', 'stone', 'dimstone', 'limestone'];
// Some are only on an old map: the survey searched for them and found nothing.
const isFound = (r) => !/\bnot found\b/i.test(r.p.CONDITION ?? '');
function coloradoWorkings(rows) {
  return [...byKey(rows.filter(isFound), (p) => p.UniqueID)].map(([number, openings]) => {
    const read = openings.map((r) => {
      // Without a mineral of its own an opening of the category uranium is a uranium working, unless no radiation was measured.
      const byCategory = /^(industrial material|metals)?$/.test(text(r.p.COMMOD_T) ?? '') && text(r.p.COMMOD) === 'uranium' && !/no radioactivity above background/i.test(r.p.COMMENTS ?? '');
      return { ...r, found: fromText(byCategory ? 'uranium' : workingsMinerals(r.p.COMMOD_T)).filter((c) => !QUARRIED.includes(c.mineral)) };
    });
    const telling = read.filter((r) => r.found.length > 0);
    const { lead, farthest } = middleOf(telling.length > 0 ? telling : read, 'FID');
    const types = new Map();
    for (const { p } of openings) {
      const type = /^(not available|other)?$/.test(text(p.HTYPE) ?? '') ? 'opening of another kind' : text(p.HTYPE);
      types.set(type, (types.get(type) ?? 0) + 1);
    }
    return {
      number, name: lead.p.SITENAME_1, at: lead.at, all: [...new Set(telling.map((r) => text(r.p.COMMOD_T)?.replace(/^(industrial material|metals)$/, 'uranium') ?? 'uranium'))].join('; '), kind: kindOf(...openings.map((r) => r.p.COMMOD_T)),
      commodities: [...new Map(telling.flatMap((r) => r.found).map((c) => [c.mineral, c])).values()],
      note: joined('Old workings found by the survey of the 1990s: ' + [...types].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map(([type, n]) => n + ' ' + (n > 1 ? type.replace(/^(opening|\S+(?: \S+)?$)/, '$1s') : type)).join(', ') + '.',
        farthest >= 1000 ? 'They lie apart' + farOff(farthest) : null, sentence('Also called', lead.p.SITENAME_2)),
    };
  });
}

// Its "rhenium" stands beside platinum and chromium with the sign Rh: it is rhodium. Where the commodity is only a use, such as
// "energy minerals" or "stone, crushed" for cinders, the abbreviation names the mineral.
const OREGON_USES = /energy minerals|oil drilling materials and fillers|cement materials|lightweight aggregates|stone, crushed/gi;
function oregonMinerals(p) {
  const short = p.CommodityAbbreviation ?? '';
  const list = /\bRh\b/.test(short) ? p.Commodity?.replace(/rhenium/gi, 'rhodium') : p.Commodity;
  const real = fromText(short, ['coal', 'bentonite', 'limestone', 'pumice', 'perlite']).map((c) => NAME[c.mineral].split(',')[0]).join(', ');
  return real && list?.search(OREGON_USES) >= 0 ? list.replace(OREGON_USES, real) : list;
}
function oregon(rows) {
  return rows.map(({ p, at }) => ({
    number: p.MILO_ID, name: p.SiteName, all: oregonMinerals(p), at, mrdsNumber: text(p.USGSID), kind: kindOf(p.DepositType),
    commodities: fromText(oregonMinerals(p)),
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
    layers: [{ fields: ['SITE_NAME', 'SYNONYM', 'COMMODITY', 'MAJOR', 'MINOR', 'OCCURRENCE', 'STATUS', 'DEP_TYPE', 'HR_TYPE', 'ORE_MINERALS', 'UTM_E_NAD83', 'UTM_N_NAD83',
      'DEP_MODEL', 'DEP_FORM', 'HR_FORMATION', 'ALTERATION', 'LOCAL_STRUCTURE', 'ORE_CONTROL', 'STRIKE', 'DIP', 'IGNEOUS_NAME', 'IGNEOUS_TYPE', 'NON_ORE_MINERALS', 'DEP_SIZE', 'PRODUCTION', 'PRODUCT_COM',
      'WORKINGS', 'WORK_DEPTH_FT', 'GEOLOGY_COM'] }],
  },
  mines_wy: {
    short: 'wy', records: wyoming,
    layers: [{
      fields: ['Site_ID', 'Site_Name_Primary', 'Site_Name_Secondary', 'Site_Designation', 'Com_Desc', 'Host_Rock_1_Type', ...WYOMING_CODES, 'CS_OtherIndusMin', 'Claim_Info', 'Mine_Type',
        'Other_Commodities', 'Major_Minerals', 'Minor_Minerals_Elements', 'Site_Desc'],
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
      { path: '/CriticalMinerals/MapServer/0', fields: ['Commodity', 'Site_Name', 'Production', 'Resource', 'Citation', 'Latitude', 'Longitude', 'Latitude__WGS84_', 'Longitude__WGS84_'] },
      { path: '/IndustrialMinerals/MapServer/0', fields: ['Commodity', 'Number', 'Name', 'References'] },
    ],
  },
  mines_co: { short: 'co', records: colorado, layers: [{ fields: ['GenericPoi', 'Name', 'LCST', 'DVEL', 'DVEL2', 'MNZ', 'MNZ2', 'MNZ3', 'X', 'Y', 'CoordSys'] }] },
  mines_nm: {
    short: 'nm', records: newMexico,
    layers: [{ name: /^REE_Mine Events$/, fields: ['Mine_Id', 'Mine_Name', 'Commodities_produced', 'Commodities_Present_not_Produced', 'Deposit_Type', 'Reference'] },
      ...[6, 7, 8, 9].map((layer) => ({ path: '/' + layer, fields: ['Mine_id', 'Mine_name', 'Commodity_', 'Commoditie', 'Commodit_1', 'Type_of_de'] }))],
  },
  mines_nv_gold: {
    short: 'nvau', records: nevadaGold, numberFromPlace: true, once: true,
    layers: [{ fields: ['DEPOSIT', 'MINE', 'COM_MAJOR', 'COM_OTHERS', 'RESERVES_R', 'PRODUCTION', 'HOST_ROCK', 'MIN_AGE', 'DEPOSIT_TY', 'MINE_TYPE', 'STATUS'] }],
  },
  mines_wy_u: {
    short: 'wyu', records: wyomingUranium,
    layers: [[/^InSituRecoverySites$/, ['facilitytype', 'status']], [/^ConventionalMines$/, ['status', 'totaloreproduced_tons', 'avgproducedoregrade_percentu3o8', 'hasbyproductv2o5']],
      [/^Occurrences$/, ['occurrencetype', 'chemicalanalysis_cuppm', 'radiometricanalysis_euppm', 'isatdepth', 'occurrencenotes', 'locationnotes', 'plss']]].map(([name, fields]) => (
      { name, fields: ['globalid', 'name', 'alternativename', 'oredeposittype', 'hostformations', 'oreminerals', 'locationconfidence', ...fields] })),
  },
  mines_nm_lists: {
    short: 'nml', records: newMexicoLists, once: true,
    layers: [['mining/REE/NM_REE_mines_deposits_occurrences.xlsx', 'MinesData'], ['mining/REE/TugnstenMines9_20_2021.xlsx', 'Mines'], ['mines/LithiumMines4_16_21.xlsx', 'Mines']].map(([file, sheet]) => ({
      file, sheet, fields: ['Mine_id', 'Mine_name', 'Lat_DD', 'Long_DD', 'Coor_system', 'Location_assurrance', 'Commodities_produced', 'Commodities_present_not_produced', 'Operating_status', 'Development', 'Host_formation', 'Type_of_deposit', 'References', 'USGS_Deposit_Id_number'],
    })),
  },
  mines_co_aml: {
    short: 'aml', records: coloradoWorkings, once: true, kindFromName: false, // "above Black Placer claim" says where an adit is
    layers: [{ fields: ['FID', 'UniqueID', 'SITENAME_1', 'SITENAME_2', 'HTYPE', 'COMMOD', 'COMMOD_T', 'CONDITION', 'COMMENTS'] }],
  },
  mines_or: { short: 'or', records: oregon, layers: [{ fields: ['MILO_ID', 'SiteName', 'Commodity', 'CommodityAbbreviation', 'DepositType', 'USGSID'] }] },
};
const SOURCES = Object.keys(PLANS);
// Points that lie far from the township and section the same record gives (review of 26 December 2026). Shown, not counted.
const MISPLACED = {
  'nvau:juniata-underground-aurora-mine:-118.891,38.754': 'The source also gives it in T5N R28E, some 50 km south, where its other Juniata record lies.',
  'nvau:west-group-west-group-c-w-and-g-d-b-claims:-119.010,40.497': 'The source also gives it in T29N R32E, some 50 km east, where MRDS has it; the point is that of the Twin Buttes Mine.',
  'nvau:lynn-creek-placers:-115.076,40.911': 'The source also gives it in T35N R51E, some 93 km west, in the Lynn district.',
  'nm:NMSO0027': 'The newer list of the same survey puts it some 9.5 km away, in the township it names.',
  'wyu:m2cd6d928-422e-4671-a61c-60076a717268': 'The source also gives it in T46N R76W, some 28 km north.',
};
const ONCE = SOURCES.filter((code) => PLANS[code].once); // finished lists, which do not change any more

// ---------------------------------------------------------------- repeats

// Names that only say what a place is; mrds.js holds the rules for all other names.
const ONLY_KIND = '^((the|a|an|old|small|numerous|several|two|three|four|five|six|collapsed|covered|reclaimed|vein|sample|samples|cu|carbonatite|carbonitite|phosphate|'
  + 'titanium|iron|fluorite|fluorspar|fluorine|rare|earth|thorium|uranium|pegmatite|airborne|anomaly|area|adits?|shafts?|prospects?|claims?|deposits?|occurrences?|mines?|quarry|pits?)( |$))+$';

const SAME_POINT_M = 50;
const RANK = [0, 1, 3, 2]; // by reason: the source's number, the same name, the same commodity nearby, the full name farther off

// Oregon lists single workings, most of them only called "prospect" or "adit": those join the nearest mine of its own list too.
const LISTS_WORKINGS = 'mines_or';
// Colorado's survey names areas, such as a gulch or a ridge, not mines: workings near a recorded mine of the same metal are taken for that mine's.
const LISTS_AREAS = 'mines_co_aml';
// These list their mines one by one, Wyoming its producers with their tons: two of them are never one record without a telling name.
const ONE_BY_ONE = ['wyu:m', PLANS.mines_nm_lists.short + ':'];
const listOneByOne = (id) => ONE_BY_ONE.find((start) => id.startsWith(start));
// Few places hold these, so two records of one of them nearby are one place. Of gold or copper, two mines with different names are two mines.
const FEW_PLACES = ['ree', 'f'];

// Marks each record from another source than MRDS that repeats an earlier one, so that a mine counts once per commodity.
// MRDS comes first, then USMIN, then the states. A repeat points to a record that is itself none.
// Oregon and Montana give the old numbers of MRDS, which its service does not have: they only join records of one list.
// The three files of New Mexico name the same mine in their other list and in MRDS, which makes those two one mine as well.
// Call it in the transaction that changed the records.
async function markMineRepeats(db) {
  const setting = async (key) => Number(await getSetting(db, key));
  const [exact, similar, same, sameName, sameNumber] = [await setting('mrds_duplicate_m'), await setting('mrds_similar_m'), await setting('mines_same_m'), await setting('mines_same_name_m'), await setting('mines_same_number_m')];
  // Set below, from the records as they are now.
  await db.query("UPDATE geo.mrds_commodity SET counts = true, why_not = NULL WHERE why_not = 'beside'");
  // Tables rather than one query, so that the names are read of these few records only.
  await db.query('DROP TABLE IF EXISTS pg_temp.near_mine, pg_temp.near_site, pg_temp.near_held');
  await db.query(
    `CREATE TEMP TABLE near_mine AS
     SELECT a.dep_id AS a, b.dep_id AS b, a.source_code <> b.source_code AS other, false AS numbered, ST_Distance(a.geom::geography, b.geom::geography) AS metres
       FROM geo.mrds a JOIN geo.mrds b ON a.dep_id <> b.dep_id AND NOT b.is_district
            AND b.geom && ST_Expand(a.geom, $1::float8 / (111000 * cos(radians(ST_Y(a.geom)))) * 1.01, $1::float8 / 111000 * 1.01)
      WHERE a.source_code <> 'usgs_mrds'
     UNION ALL
     SELECT a.dep_id, b.dep_id, true, true, ST_Distance(a.geom::geography, b.geom::geography)
       FROM geo.mrds a JOIN geo.mrds b ON b.dep_id = a.mrds_number AND b.source_code = 'usgs_mrds' AND NOT b.is_district
       WHERE a.source_code <> 'usgs_mrds'
      UNION ALL
      SELECT a.dep_id, b.dep_id, false, true, ST_Distance(a.geom::geography, b.geom::geography)
        FROM geo.mrds a JOIN geo.mrds b ON b.mrds_number = a.mrds_number AND b.source_code = a.source_code AND b.dep_id <> a.dep_id
       WHERE a.source_code <> 'usgs_mrds' AND a.mrds_number ~ '[0-9]{4}' AND ST_DWithin(a.geom::geography, b.geom::geography, $1::float8)
     UNION ALL
     SELECT a.dep_id, b.dep_id, true, true, ST_Distance(a.geom::geography, b.geom::geography)
       FROM geo.mrds l CROSS JOIN LATERAL unnest(l.same_as || l.dep_id) AS x (id) JOIN geo.mrds a ON a.dep_id = x.id AND a.source_code <> 'usgs_mrds'
            JOIN geo.mrds b ON b.dep_id = ANY (l.same_as) AND b.dep_id <> a.dep_id AND NOT b.is_district AND ST_DWithin(a.geom::geography, b.geom::geography, $2::float8)
      WHERE l.same_as IS NOT NULL`,
    [Math.max(exact, similar, same, sameName), sameNumber]
  );
  // A row per name: its own, the others its source gives, and each without words that only number a claim, so that "Jack No. 2" is "Jack #2".
  await db.query(
    `CREATE TEMP TABLE near_site AS
     WITH site AS (SELECT dep_id, grade, geom, is_district, x.name FROM geo.mrds CROSS JOIN LATERAL unnest(other_names || site_name) AS x (name)
                    WHERE x.name IS NOT NULL AND dep_id IN (SELECT a FROM near_mine UNION SELECT b FROM near_mine)),
          plain AS (SELECT dep_id, grade, geom, is_district, regexp_replace(name, '\\m((nos?|numbers?)\\M[ .#]*(?=[0-9])|claims?\\M)', ' ', 'gi') AS name FROM site WHERE name ~ '[0-9]')
     SELECT dep_id, grade, geom, is_district, name AS site_name FROM site
     UNION SELECT dep_id, grade, geom, is_district, name FROM plain
            WHERE regexp_replace(lower(name), '\\m(mines?|prospects?|groups?|pits?|shafts?|and|the)\\M', '', 'g') ~ '[a-z]{3}'`
  );
  // By mineral: one source can say Tungsten where another says Tungsten, Mill Concentrate.
  await db.query(
    `CREATE TEMP TABLE near_held AS SELECT DISTINCT c.dep_id, n.code
       FROM geo.mrds_commodity c JOIN app.mineral n ON c.name = ANY (n.record_names) WHERE c.counts AND c.dep_id IN (SELECT a FROM near_mine UNION SELECT b FROM near_mine)`
  );
  await db.query('CREATE INDEX ON near_held (dep_id, code)');
  await db.query('ANALYZE near_held');
  await db.query('ANALYZE near_mine');
  await db.query('ANALYZE near_site');
  // Whole numbers are compared: "Long Park 1" is no part of "Long Park 15".
  const pairs = (await db.query(
    `WITH ${usableNames('near_site')}, marked AS (SELECT *, regexp_replace(stem, '([0-9]+)', '<\\1>', 'g') AS whole FROM usable)
     SELECT DISTINCT ON (a, b) * FROM (
       SELECT n.a, n.b, n.metres, coalesce(x.name !~ $6, false) AND n.a NOT LIKE $10 AS named, x.name, x.stem, coalesce(x.stem = y.stem AND x.name !~ $6, false) AS same_stem,
              coalesce((strpos(x.whole, y.whole) > 0 OR strpos(y.whole, x.whole) > 0) AND x.name !~ $6 AND y.name !~ $6, false) AS alike, h.shared, CASE
                WHEN n.numbered THEN 0
                WHEN x.stem = y.stem AND x.name !~ $6 AND n.metres <= CASE WHEN x.name = y.name THEN $3::float8 ELSE $4 END THEN 1
                WHEN (n.other OR (n.a LIKE $8 AND coalesce(x.name ~ $6, true))) AND h.shared
                  THEN CASE WHEN n.metres <= CASE WHEN strpos(x.whole, y.whole) = 0 AND strpos(y.whole, x.whole) = 0 AND x.name !~ $6 AND y.name !~ $6 AND NOT h.few AND n.a NOT LIKE $10 THEN $4::float8 ELSE $5 END THEN 2 WHEN x.name = y.name AND x.name !~ $6 AND n.metres <= $7 THEN 3 END END AS reason
         FROM near_mine n LEFT JOIN marked x ON x.dep_id = n.a LEFT JOIN marked y ON y.dep_id = n.b
              CROSS JOIN LATERAL (SELECT count(*) > 0 AS shared, coalesce(bool_or(code = ANY ($9)), false) AS few FROM near_held c JOIN near_held d USING (code) WHERE c.dep_id = n.a AND d.dep_id = n.b) h) AS p
      WHERE reason IS NOT NULL ORDER BY a, b, reason, same_stem DESC, alike DESC, named DESC, name`,
    [GENERIC, ADDED, exact, similar, same, ONLY_KIND, sameName, PLANS[LISTS_WORKINGS].short + ':%', FEW_PLACES, PLANS[LISTS_AREAS].short + ':%']
  )).rows;
  // What other lists hold beside each area of old workings.
  const beside = new Map((await db.query(
    `SELECT n.a, array_agg(DISTINCT c.code) AS codes FROM near_mine n JOIN near_held c ON c.dep_id = n.a JOIN near_held d ON d.dep_id = n.b AND d.code = c.code
      WHERE n.other AND n.a LIKE $1 AND n.metres <= $2 GROUP BY n.a`, [PLANS[LISTS_AREAS].short + ':%', same]
  )).rows.map((r) => [r.a, r.codes]));
  await db.query('DROP TABLE near_mine, near_site, near_held');

  const mines = (await db.query(
    `SELECT m.dep_id, m.source_code AS source, m.deposit_kind AS kind, m.same_as, coalesce(bool_or(c.why_not = 'group'), false) AS is_group, ST_X(m.geom) AS lon, ST_Y(m.geom) AS lat, coalesce(array_agg(DISTINCT n.code) FILTER (WHERE c.counts AND n.code IS NOT NULL), '{}') AS counted
       FROM geo.mrds m LEFT JOIN geo.mrds_commodity c USING (dep_id) LEFT JOIN app.mineral n ON c.name = ANY (n.record_names) WHERE m.source_code <> 'usgs_mrds'
      GROUP BY m.dep_id, m.source_code ORDER BY m.source_code <> 'mines_usmin', m.source_code, m.dep_id COLLATE "C"`
  )).rows;
  const roots = new Map(); // each record already settled, and the one that stands for its mine
  const counted = new Map(); // what already counts for that mine
  const add = (root, name) => counted.set(root, (counted.get(root) ?? new Set()).add(name));
  const mrds = (await db.query(
    `SELECT m.dep_id, coalesce(m.duplicate_of, m.dep_id) AS root, ST_X(m.geom) AS lon, ST_Y(m.geom) AS lat, coalesce(array_agg(DISTINCT n.code) FILTER (WHERE c.counts AND n.code IS NOT NULL), '{}') AS counted
       FROM geo.mrds m LEFT JOIN geo.mrds_commodity c ON c.dep_id = m.dep_id LEFT JOIN app.mineral n ON c.name = ANY (n.record_names)
      WHERE m.source_code = 'usgs_mrds' AND NOT m.is_district GROUP BY m.dep_id`
  )).rows;
  for (const m of mrds) {
    roots.set(m.dep_id, m.root);
    m.counted.forEach((name) => add(m.root, name));
  }
  const near = new Map(mines.map((m) => [m.dep_id, []]));
  for (const p of pairs) near.get(p.a).push(p);
  const at = new Map([...mrds, ...mines].map((m) => [m.dep_id, [m.lon, m.lat]]));
  // Repeats of repeats may not wander off.
  const inReach = (p, root) => p.reason === 0 || metresApart(at.get(p.a), at.get(root)) <= (p.reason === 3 ? sameName : 2 * same);
  // Workings without a name come last of their list, so that they join a mine that has one.
  const nameless = (m) => m.source === LISTS_WORKINGS && near.get(m.dep_id).some((p) => !p.named);
  // So do points for a group, or two deposits would be one through the point between them.
  const isLast = (m) => Number(m.is_group || nameless(m));
  mines.sort((x, y) => (x.source === y.source ? isLast(x) - isLast(y) : 0));
  const sourceOf = new Map(mines.map((m) => [m.dep_id, m.source]));
  const named = new Map(); // per source and record: the pairs in which that source has it by name, however far
  for (const p of pairs) {
    if (p.reason === 2) continue;
    const key = sourceOf.get(p.a) + ' ' + p.b;
    named.set(key, [...(named.get(key) ?? []), p]);
  }
  const rivals = (p) => (named.get(sourceOf.get(p.a) + ' ' + p.b) ?? []).filter((q) => q.a !== p.a);
  // A name that differs only in a word such as Mine tells more than a neighbour, or a further name far off.
  const rank = (p) => (p.reason === 2 && p.same_stem ? 1.5 : RANK[p.reason]);
  // Of a list that gives its mines one by one, the nearest takes a record of another name; one that has its own elsewhere takes none.
  const takes = new Map();
  const closer = (p, q) => (rank(p) - rank(q) || p.metres - q.metres || (p.a < q.a ? -1 : 1)) < 0;
  for (const p of pairs) {
    const list = listOneByOne(p.a);
    if (!list || p.b.startsWith(list) || !p.named || near.get(p.a).some((q) => q !== p && !q.b.startsWith(list) && rank(q) < Math.min(rank(p), 2))) continue;
    if (!takes.has(list + p.b) || closer(p, takes.get(list + p.b))) takes.set(list + p.b, p);
  }
  const statedBy = new Map(); // a record that the source says is another of its mines
  for (const m of mines) for (const id of m.same_as ?? []) statedBy.set(id, [...(statedBy.get(id) ?? []), m.dep_id]);
  const isTaken = (p) => {
    const list = listOneByOne(p.a);
    if (!list || !p.named || p.b.startsWith(list)) return false;
    const first = takes.get(list + p.b);
    const stated = statedBy.get(p.b)?.filter((id) => id.startsWith(list)) ?? [];
    return (first !== undefined && first.a !== p.a && first.stem !== p.stem) || (stated.length > 0 && !stated.includes(p.a));
  };
  // Some numbers are typed wrong: an MRDS record of the mine's own name on the spot goes before a number that leads farther off.
  const isOutdone = (p) => !near.has(p.b) && !(p.alike && p.metres <= same)
    && near.get(p.a).some((q) => q.reason !== 0 && !near.has(q.b) && (p.alike ? q.same_stem : q.alike) && q.shared && q.metres <= same && q.metres < p.metres && holds(q));
  // A source that has the mine by name lists its neighbours as other places. A name kilometres off means the nearest record of that name only.
  const holds = (p) => (p.reason === 0 ? !isOutdone(p) : p.reason === 2 ? !isTaken(p) && (!p.named || p.metres <= SAME_POINT_M || rivals(p).length === 0)
    : p.reason === 3 ? !rivals(p).some((q) => q.metres < p.metres) : true);

  const repeats = [];
  const uncounted = []; // metals of an area that a mine beside it counts for, though it joined another
  const kinds = new Map(); // what the repeats of a mine say it is: only those surely of the same place
  for (const mine of mines) {
    // A mine that already counts for one of its commodities comes first, or this one would count again beside it. Among those, the name
    // decides before the number of commodities shared: a neighbour that lists one metal more is not the mine of that name.
    const best = near.get(mine.dep_id).filter((p) => roots.has(p.b) && inReach(p, roots.get(p.b)) && holds(p)).map((p) => {
      const root = roots.get(p.b);
      return { ...p, root, shared: mine.counted.filter((name) => counted.get(root)?.has(name)).length, order: near.has(root) ? 1 : 0 };
    }).sort((x, y) => (y.shared > 0) - (x.shared > 0) || rank(x) - rank(y) || y.shared - x.shared || x.order - y.order || x.metres - y.metres || (x.root < y.root ? -1 : 1))[0];
    const root = best ? best.root : mine.dep_id;
    if (best) repeats.push({ dep_id: mine.dep_id, root });
    if (best && mine.kind && (best.reason !== 2 || best.metres <= SAME_POINT_M)) kinds.set(root, (kinds.get(root) ?? new Set()).add(mine.kind));
    roots.set(mine.dep_id, root);
    for (const name of mine.counted) {
      if (beside.get(mine.dep_id)?.includes(name) && !counted.get(root)?.has(name)) uncounted.push({ dep_id: mine.dep_id, code: name });
      else add(root, name);
    }
  }
  await db.query(
    `UPDATE geo.mrds m SET duplicate_of = r.root
       FROM geo.mrds x LEFT JOIN jsonb_to_recordset($1::jsonb) AS r (dep_id text, root text) USING (dep_id)
      WHERE x.dep_id = m.dep_id AND m.source_code <> 'usgs_mrds' AND m.duplicate_of IS DISTINCT FROM r.root`,
    [JSON.stringify(repeats)]
  );
  await db.query(
    `UPDATE geo.mrds_commodity c SET counts = false, why_not = 'beside'
       FROM jsonb_to_recordset($1::jsonb) AS r (dep_id text, code text) JOIN app.mineral n USING (code)
      WHERE c.dep_id = r.dep_id AND c.name = ANY (n.record_names) AND c.counts`,
    [JSON.stringify(uncounted)]
  );
  await db.query(
    `UPDATE geo.mrds m SET repeat_kind = r.kind
       FROM geo.mrds x LEFT JOIN jsonb_to_recordset($1::jsonb) AS r (dep_id text, kind text) USING (dep_id)
      WHERE x.dep_id = m.dep_id AND m.repeat_kind IS DISTINCT FROM r.kind AND (m.repeat_kind IS NOT NULL OR r.kind IS NOT NULL)`,
    [JSON.stringify([...kinds].map(([dep_id, said]) => ({ dep_id, kind: said.size > 1 ? 'both' : [...said][0] })))]
  );
  return repeats.length;
}

// ---------------------------------------------------------------- the sync

// The rows of a sheet as { p: fields, at: null }. Columns are found by the titles in its first row.
async function readFile(read, url, { sheet, fields }) {
  const broken = (why) => new Error('stopped: the file ' + url.split('/').at(-1) + ' could not be read (' + why + '). Nothing was changed.');
  const [head, ...rows] = readSheet(await read(url), sheet, broken);
  const columns = new Map([...(head ?? [])].map(([column, title]) => [title, column]));
  const gone = fields.filter((f) => !columns.has(f));
  if (gone.length > 0) throw broken('it has no column ' + gone.join(', '));
  return rows.filter((r) => [...r.values()].some(Boolean)).map((r) => ({ p: Object.fromEntries(fields.map((f) => [f, r.get(columns.get(f)) ?? ''])), at: null }));
}

async function readFiles(read, plan, url, { onStart, onRead }) {
  const files = [];
  for (const layer of plan.layers) files.push(await readFile(read, url + layer.file, layer));
  const rows = files.reduce((sum, f) => sum + f.length, 0);
  await onStart(rows);
  await onRead(rows);
  return files;
}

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

// Each once and none empty, or null for no list at all.
const listOf = (values, except) => {
  const list = [...new Set((values ?? []).map(text))].filter((v) => v !== null && v !== text(except));
  return list.length > 0 ? list : null;
};

const placed = ({ at, srid = 4326 }) => at !== null && at !== undefined && (srid === 26913 || (at[0] >= -180 && at[0] < 0 && at[1] > 0 && at[1] <= 90));

// `read` downloads a file, for the lists that are no map service.
function syncMines(code, { read = createDownloader('New Mexico Bureau of Geology').read } = {}) {
  const plan = PLANS[code];
  if (!plan) throw new Error('no such source of mine records: ' + code);
  return (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, code, async (source, runId, { finish, progress }) => {
    if ((await db.query('SELECT count(*)::int AS n FROM land.state')).rows[0].n === 0) {
      throw new Error('load the state boundaries first: npm run sync -- states');
    }
    const states = await coveredStates(db);
    let done = 0;
    let expected = 0;
    const layers = await (plan.layers[0].file ? readFiles.bind(null, read) : readLayers.bind(null, arcgis))(plan, source.url, {
      onStart: async (n) => { expected = n; await stopIfShrunk(db, code, n); await progress(0, n); },
      onRead: async (n) => { done += n; await progress(done, expected); onProgress(done, expected); },
    });
    const wanted = numbered(plan.records(...layers).filter((r) => r.commodities.length > 0), plan);
    for (const r of wanted.filter(({ dep_id: id }) => MISPLACED[id])) {
      r.commodities = r.commodities.map((c) => ({ ...c, whyNot: 'place' }));
      r.note = joined('The position is doubtful.', MISPLACED[r.dep_id], r.note);
    }
    const usable = wanted.filter(placed);

    await db.query('DROP TABLE IF EXISTS pg_temp.stage_mine');
    await db.query(
      `CREATE TEMP TABLE stage_mine (dep_id text, site_name text, dev_status text, url text, all_commodities text, note text, geology text,
              mrds_number text, deposit_kind text, state text, other_names text[], same_as text[], commodities jsonb, geom geometry(Point, 4326))`
    );
    await db.query(
      `INSERT INTO stage_mine (dep_id, site_name, dev_status, url, all_commodities, note, geology, mrds_number, deposit_kind, other_names, same_as, commodities, geom)
       SELECT dep_id, name, status, url, all_commodities, note, geology, mrds_number, deposit_kind, other_names, same_as, commodities, ST_Transform(ST_SetSRID(ST_MakePoint(x, y), srid), 4326)
         FROM jsonb_to_recordset($1::jsonb) AS t (dep_id text, name text, status text, url text, all_commodities text, note text, geology text,
              mrds_number text, deposit_kind text, other_names text[], same_as text[], commodities jsonb, x float8, y float8, srid integer)`,
      [JSON.stringify(usable.map((r) => ({
        dep_id: r.dep_id, name: text(r.name), status: text(r.status), url: text(r.url), all_commodities: text(r.all), note: text(r.note), geology: text(r.geology), mrds_number: r.mrdsNumber ?? null, deposit_kind: r.kind ?? (plan.kindFromName === false ? null : kindByName(r.name)),
        other_names: listOf(r.otherNames, r.name), same_as: listOf(r.sameAs),
        commodities: r.commodities.map((c, i) => ({ line: i + 1, name: NAME[c.mineral], code: c.mineral.toUpperCase(), importance: c.importance ?? 'Unknown', why_not: c.whyNot ?? null })),
        x: r.at[0], y: r.at[1], srid: r.srid ?? 4326,
      }))).replaceAll('\\u0000', '')]
    );
    await cutToStates(db, 'stage_mine', states, await nearStates(db));

    const result = await inTransaction(db, async () => {
      const before = (await db.query('SELECT count(*)::int AS n FROM geo.mrds WHERE source_code = $1', [code])).rows[0].n;
      const kept = (await db.query('SELECT count(*)::int AS n FROM stage_mine')).rows[0].n;
      if (kept === 0) throw new Error('stopped: no record of a mineral that can be followed was found in the covered states. Nothing was changed.');
      // The source can be complete and still write its commodities in a new way.
      if (kept < before / 2) throw new Error('stopped: only ' + say(kept) + ' usable records were found, against ' + say(before) + ' in the last sync. Nothing was changed.');
      // Deleted, not truncated, so that the map can go on reading.
      await keepMarks(db, code);
      await db.query('DELETE FROM geo.mrds WHERE source_code = $1', [code]);
      await db.query(
        `INSERT INTO geo.mrds (dep_id, site_name, dev_status, state, url, source_code, all_commodities, note, geology, mrds_number, deposit_kind, other_names, same_as, geom)
         SELECT dep_id, site_name, dev_status, state, url, $1, all_commodities, note, geology, mrds_number, deposit_kind, other_names, same_as, geom FROM stage_mine`,
        [code]
      );
      await db.query(
        `INSERT INTO geo.mrds_commodity (dep_id, line, name, code, importance, counts, why_not)
         SELECT s.dep_id, c.line, c.name, c.code, c.importance, c.why_not IS NULL, c.why_not
           FROM stage_mine s CROSS JOIN LATERAL jsonb_to_recordset(s.commodities) AS c (line integer, name text, code text, importance text, why_not text)`
      );
      const t = (await db.query(
        `SELECT count(DISTINCT c.name)::int AS minerals, count(DISTINCT m.dep_id) FILTER (WHERE m.deposit_kind IN ('placer', 'both'))::int AS placers,
                count(DISTINCT m.dep_id) FILTER (WHERE NOT c.counts)::int AS shown
           FROM geo.mrds m JOIN geo.mrds_commodity c USING (dep_id) WHERE m.source_code = $1`,
        [code]
      )).rows[0];
      await giveBackMarks(db); // after the count above, which is of this list alone
      const lost = wanted.length - usable.length;
      const merged = {
        read: done, new: Math.max(kept - before, 0),
        message: say(kept) + ' records kept, of ' + say(t.minerals) + ' minerals; ' + say(t.placers) + ' are placers. ' +
          say(t.shown) + ' are shown but not counted for one mineral or more.',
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

// A list read again keeps the marks it had until the repeats are marked anew, after the last list: without them its mines would count twice meanwhile,
// and for good where that step fails. Call keep before the records are deleted, and give back after; both in the same transaction.
async function keepMarks(db, source) {
  await db.query('DROP TABLE IF EXISTS pg_temp.kept_mark, pg_temp.kept_beside');
  await db.query('CREATE TEMP TABLE kept_mark AS SELECT dep_id, duplicate_of, repeat_kind FROM geo.mrds WHERE source_code = $1 AND (duplicate_of IS NOT NULL OR repeat_kind IS NOT NULL)', [source]);
  await db.query("CREATE TEMP TABLE kept_beside AS SELECT c.dep_id, c.name FROM geo.mrds_commodity c JOIN geo.mrds m USING (dep_id) WHERE m.source_code = $1 AND c.why_not = 'beside'", [source]);
}
async function giveBackMarks(db) {
  // MRDS says for itself which of its records repeat another.
  await db.query(
    `UPDATE geo.mrds m SET repeat_kind = k.repeat_kind, duplicate_of = CASE WHEN m.source_code = 'usgs_mrds' THEN m.duplicate_of ELSE (SELECT r.dep_id FROM geo.mrds r WHERE r.dep_id = k.duplicate_of) END
       FROM kept_mark k WHERE k.dep_id = m.dep_id`);
  await db.query("UPDATE geo.mrds_commodity c SET counts = false, why_not = 'beside' FROM kept_beside k WHERE c.dep_id = k.dep_id AND c.name = k.name AND c.counts");
  await db.query('DROP TABLE kept_mark, kept_beside');
}

// Once after the lists, since marking them all takes as long for one new list as for ten.
const syncMineRepeats = (db) => recordSync(db, 'mine_repeats', async (source, runId, { finish }) => {
  const result = await inTransaction(db, async () => {
    const repeats = await markMineRepeats(db);
    const read = (await db.query('SELECT count(*)::int AS n FROM geo.mrds')).rows[0].n;
    const merged = { read, message: say(repeats) + (repeats === 1 ? ' record repeats' : ' records repeat') + ' a mine that another record has, and ' + (repeats === 1 ? 'does' : 'do') + ' not count a second time.' };
    await finish(merged);
    return merged;
  });
  await db.query('ANALYZE geo.mrds').catch(() => {});
  return result;
});

module.exports = { syncMineRepeats, keepMarks, giveBackMarks, kindOf, SOURCES, ONCE, syncMines, markMineRepeats };
