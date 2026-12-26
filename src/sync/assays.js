// Analyses of rock, sediment and soil from three more sources: Earth MRI of the USGS, the New Mexico survey, and
// the assays Oregon made for prospectors from 1937 to 1985.
//
// Shown beside the scores, never in them, and kept out of the township figure of geochem.js: these samples were
// chosen by people looking for ore, and Oregon's are placed only on the section they name.
'use strict';

const { inTransaction } = require('../db');
const { recordSync } = require('./run');
const { stopIfShrunk, coveredStates } = require('./stage');
const { cutToStates, nearStates } = require('./mrds');
const { parseCsv } = require('./prices');
const { createDownloader } = require('../download');
const { readSheet } = require('../xlsx');
const { ordinaryWords, describe, siteName, holders } = require('./oregon-text');

// Raise this when the rules below change, so that a file that did not change is worked out again.
const RULES = 2;
const PERCENT = 10000;
const OUNCE = 34.2857; // troy ounces per short ton

const say = (n) => Number(n).toLocaleString('en-US');
const text = (value) => {
  const clean = value === null || value === undefined ? '' : String(value).replaceAll('\0', '').replace(/\s+/g, ' ').trim();
  return clean === '' ? null : clean;
};
const joined = (parts, by = '; ') => [...new Set(parts.map(text).filter(Boolean))].join(by) || null;
// Worked up before it was analysed. That ore was panned as a test, or that somebody looked for a concentrate and found none, does not count.
const WORKED_UP = new RegExp([
  'concentrates?\\b', '\\bconc\\b', '(?:partially|slightly) concentrated', 'sand,? \\(?concentrated', '\\bamalgam(?!ation assay)', 'bullion', 'dor[eé]\\b', 'sponge gold|gold sponge', 'retort', '(?:gold|silver) button',
  '\\bslag\\b', 'precipitate\\b', '^pann(?:ed|ings)', 'panned & pulverized', 'heavies\\b[^.;]*pannings', '\\bsluice', 'gold removed', 'from \\d+ (?:buckets|yards) of gravel', '^magnetic separation', '\\bpanned (?:placer|sand|from)|\\brough panned|\\bsand,? \\(?panned',
].join('|'), 'i');
const FOUND_NONE = /(?:\bno\b|without finding|did(?: not|n'?t) reveal)[^.;]*?concentrates?\b|assay concentrate|concentrate for/gi;
const workedUp = (...words) => words.map((w) => (text(w) ?? '').replace(FOUND_NONE, '')).some((w) => WORKED_UP.test(w));

// The elements whose mineral can be followed, except the main elements of ordinary rock.
const ELEMENTS = ['Ag', 'As', 'Au', 'B', 'Ba', 'Be', 'Bi', 'Cd', 'Co', 'Cr', 'Cs', 'Cu', 'F', 'Ga', 'Ge', 'Hf', 'Hg', 'In', 'Li', 'Mn', 'Mo', 'Nb', 'Ni', 'Pb', 'Rb', 'Re', 'Sb', 'Sc', 'Se', 'Sn', 'Sr',
  'Ta', 'Te', 'Th', 'Tl', 'U', 'V', 'W', 'Zn', 'Zr'];
const RARE_EARTHS = ['La', 'Ce', 'Pr', 'Nd', 'Sm', 'Eu', 'Gd', 'Tb', 'Dy', 'Ho', 'Er', 'Tm', 'Yb', 'Lu', 'Y'];
const PLATINUM = ['Pt', 'Pd'];

const value = (ppm) => ({ kind: 'value', ppm });
const less = (ppm) => ({ kind: 'less', ppm });
const found = (r) => r && ['value', 'more'].includes(r.kind);

// Of several results of one element: the highest found, as a gentle method leaves part of the metal in the rock;
// else the sharpest limit.
function best(results) {
  const all = results.filter(Boolean);
  const hits = all.filter(found).sort((a, b) => b.ppm - a.ppm);
  return hits[0] ?? all.filter((r) => r.kind === 'less').sort((a, b) => a.ppm - b.ppm)[0] ?? null;
}

// The sum of what was found of several elements; nothing found in any of `needed` says nothing of the sum.
function sum(byElement, elements, needed) {
  if (!needed.every((e) => found(byElement[e]))) return null;
  const hits = elements.filter((e) => found(byElement[e]));
  return { kind: hits.some((e) => byElement[e].kind === 'more') ? 'more' : 'value', ppm: hits.reduce((s, e) => s + byElement[e].ppm, 0), parts: hits.length };
}

// From results per element to one per mineral. More than the whole rock is a slip of the pen.
function minerals(byElement) {
  const list = ELEMENTS.map((e) => [e.toLowerCase(), byElement[e]]);
  list.push(['ree', sum(byElement, RARE_EARTHS, ['La', 'Ce'])]);
  const platinum = PLATINUM.filter((e) => found(byElement[e]));
  list.push(['pge', platinum.length > 0 ? sum(byElement, PLATINUM, platinum) : PLATINUM.map((e) => byElement[e]).find(Boolean) ?? null]);
  return list.filter(([, r]) => r && (r.ppm === undefined || (r.ppm > 0 && r.ppm <= 1e6))).map(([mineral, r]) => ({ mineral, ...r }));
}

// ---------------------------------------------------------------- Earth MRI

// Water is told in ppb of the water; WDX methods are for the main elements, too crude for traces, but for the one made for rare earths.
const EMRI_COLUMN = /^([A-Z][a-z]?)_(ppm|ppb|pct)_([A-Z0-9_]+)$/;
const EMRI_LEFT_OUT = /H2O|ICAqu|^WDX(?!RFREE$)|ABA$/;
const EMRI_TIMES = { ppm: 1, ppb: 0.001, pct: PERCENT };
// "More than 10,000" is written 10000.1111, "more than 10" 10.001111, and "less than 5" as -5.
const MORE_THAN = /^(\d+)\.0*1{4,}$/;
// Its descriptions say "near slag pile" too, so only a sample that is slag itself counts as worked up.
const IS_SLAG = /^slag\b|\bpieces (?:of )?slag\b/i;
const HEAVY_ONLY = /heavy[- ]mineral (?:fraction|concentrate|separate)s?\b/i;
const EMRI_FIELDS = ['Lab_ID', 'Field_ID', 'Ref_Flag', 'QAQC_Sample', 'Proj_Name', 'Lat_WGS84', 'Long_WGS84', 'Location_Desc', 'Sample_Type', 'Sample_Desc', 'Date_Collected', 'Sample_Source', 'Rock_Name', 'Mineralization'];
const UNSAID = /^(unknown|unidentified|other|n\/?a|none|-|not mineralized|unknown mineralization)$/i;
const said = (v) => (UNSAID.test(text(v) ?? '') ? null : v);
const EMRI_MEDIA = { rock: 'rock', sediment: 'sediment', soil: 'soil', concentrate: 'concentrate' };

const yearOf = (v) => /\b(1[89]\d\d|20\d\d)\b/.exec(text(v) ?? '')?.[1] ?? null;

function readEmri(bytes) {
  const broken = (why) => new Error('stopped: the Earth MRI table could not be read (' + why + '). Nothing was changed.');
  let rows;
  try { rows = parseCsv(bytes.toString('utf8')); } catch { throw broken('it was cut short'); }
  const head = (rows.shift() ?? []).map((h) => h.replace(/^\uFEFF/, ''));
  const at = new Map(head.map((h, i) => [h, i]));
  const gone = EMRI_FIELDS.filter((f) => !at.has(f));
  if (gone.length > 0) throw broken('it has no column ' + gone.join(', '));
  const wanted = new Set([...ELEMENTS, ...RARE_EARTHS, ...PLATINUM]);
  const columns = head.map((name, i) => ({ i, m: EMRI_COLUMN.exec(name) })).filter(({ m }) => m && wanted.has(m[1]) && !EMRI_LEFT_OUT.test(m[3])).map(({ i, m }) => ({ i, element: m[1], times: EMRI_TIMES[m[2]] }));
  if (!['Au', 'Cu', 'La', 'Ce'].every((e) => columns.some((c) => c.element === e))) throw broken('its columns of results have new names');
  if (rows.some((r) => r.length !== head.length)) throw broken('a row has too few or too many columns');
  const reading = (cell, times) => {
    const n = Number(cell);
    if (cell.trim() === '' || !Number.isFinite(n) || n === 0) return null;
    if (n < 0) return less(-n * times);
    const over = MORE_THAN.exec(cell.trim());
    return over ? { kind: 'more', ppm: Number(over[1]) * times } : value(n * times);
  };
  const samples = [];
  for (const row of rows) {
    const p = Object.fromEntries(EMRI_FIELDS.map((f) => [f, row[at.get(f)]]));
    const medium = EMRI_MEDIA[p.Sample_Type];
    // Not of the ground: standards of the laboratory, its second runs, and blanks.
    if (!medium || p.Ref_Flag === 'Yes' || p.QAQC_Sample === 'Duplicate' || /\bblank\b/i.test(p.Sample_Desc)) continue;
    const results = {};
    for (const c of columns) {
      const r = reading(row[c.i], c.times);
      if (r) (results[c.element] ??= []).push(r);
    }
    samples.push({
      number: p.Lab_ID, name: p.Field_ID, medium: HEAVY_ONLY.test(p.Sample_Desc) || (medium === 'rock' && IS_SLAG.test(p.Sample_Desc.trim())) ? 'concentrate' : medium, place: 'point', site: p.Location_Desc, collected: yearOf(p.Date_Collected),
      details: joined([said(p.Rock_Name), said(p.Mineralization), said(p.Sample_Source), p.Proj_Name]),
      x: Number(p.Long_WGS84 || NaN), y: Number(p.Lat_WGS84 || NaN), srid: 4326,
      byElement: Object.fromEntries(Object.entries(results).map(([e, list]) => [e, best(list)])),
    });
  }
  return { read: rows.length, samples };
}

// ---------------------------------------------------------------- New Mexico

const NM_FIELDS = ['SAMPLE', 'Project', 'Area', 'Reference', 'Date collected', 'Latitude', 'Longitude', 'Coordinate system', 'lithology', 'method collected', 'sample source', 'Comments'];
// Manganese is left out: some projects give it in %, others in ppm, over the same range.
const NM_ELEMENTS = [...ELEMENTS.filter((e) => e !== 'Mn'), ...RARE_EARTHS];
// The heading says gold is in ppm. These projects give it in ppb: 170 of their samples are in Earth MRI too, each a thousand times lower there.
const NM_GOLD_PPB = ['Gallinas', 'Gallinas/regional', 'Gallinas/regional/JonesCamp', 'Gallinas/regional/Sierra Larga', 'Cornudas Mountains'];
// Another project whose lowest gold would be this rich probably does the same, but nothing proves it: its gold is left out.
const NM_GOLD_DOUBT = 0.3;

function nmReading(cell, element) {
  const m = /^([<>]?)\s*(\d[\d,]*\.?\d*(?:E[+-]?\d+)?|\.\d+)(%?)$/i.exec((text(cell) ?? '').replace(/^\.(?=<)/, ''));
  if (!m) return null; // 9.8E-2 is how Excel keeps 0.098. ND, bd, n/a and slips such as "3<5"
  let ppm = Number(m[2].replaceAll(',', ''));
  if (!(ppm > 0)) return null;
  if (m[3]) ppm *= PERCENT;
  // The heading says fluorine is in %, but most projects give ppm. No rock holds 50% of it, and 5 ppm is less than any holds.
  else if (element === 'F') {
    if (m[1] === '<' ? ppm < 1 : ppm < 5) ppm *= PERCENT;
    else if (ppm < 50) return null;
  }
  return { kind: { '<': 'less', '>': 'more', '': 'value' }[m[1]], ppm };
}

const NM_DATUM = { NAD27: 4267, WGS84: 4326 }; // NAD 83, or not given: within a metre or two of WGS84, or not knowable
// Excel keeps a date as a number of days: 41984 is in 2014.
const nmYear = (v) => (/^\d{5}$/.test(v) ? String(new Date(Date.UTC(1899, 11, 30) + Number(v) * 86400000).getUTCFullYear()) : yearOf(v));

function readNewMexico(bytes) {
  const broken = (why) => new Error('stopped: the workbook of New Mexico could not be read (' + why + '). Nothing was changed.');
  const [, head, units, ...rest] = readSheet(bytes, 'ChemicalData', broken);
  const columns = new Map([...(head ?? [])].map(([column, title]) => [title, column]));
  const gone = [...NM_FIELDS, ...NM_ELEMENTS].filter((f) => !columns.has(f));
  if (gone.length > 0) throw broken('it has no column ' + gone.join(', '));
  const strange = NM_ELEMENTS.filter((e) => units?.get(columns.get(e)) !== (e === 'F' ? '%' : 'ppm'));
  if (strange.length > 0) throw broken('new units for ' + strange.join(', '));
  const rows = rest.map((r) => (field) => r.get(columns.get(field)) ?? '').filter((cell) => text(cell('SAMPLE')));
  const lowestGold = new Map();
  for (const cell of rows) {
    const r = nmReading(cell('Au'), 'Au');
    if (found(r)) lowestGold.set(cell('Project'), Math.min(r.ppm, lowestGold.get(cell('Project')) ?? Infinity));
  }
  let doubtful = 0;
  const samples = rows.map((cell) => {
    const byElement = Object.fromEntries(NM_ELEMENTS.map((e) => [e, nmReading(cell(e), e)]).filter(([, r]) => r));
    if (byElement.Au) {
      const project = cell('Project');
      if (NM_GOLD_PPB.includes(project)) byElement.Au.ppm /= 1000;
      else if (!(lowestGold.get(project) < NM_GOLD_DOUBT)) {
        delete byElement.Au;
        doubtful += 1;
      }
    }
    const [x, y] = [Number(cell('Longitude') || NaN), Number(cell('Latitude') || NaN)];
    return {
      number: cell('SAMPLE'), name: cell('SAMPLE'), place: 'point', site: cell('Area'), collected: nmYear(cell('Date collected')),
      medium: workedUp(cell('lithology'), cell('sample source'), cell('method collected')) ? 'concentrate' : 'rock',
      details: joined([cell('lithology'), cell('sample source'), cell('Reference')]),
      x, y, srid: NM_DATUM[cell('Coordinate system')] ?? 4326, byElement,
    };
  });
  return { read: rows.length, samples, doubtful };
}

// ---------------------------------------------------------------- Oregon

// Columns by element, with what turns each into ppm of the element. Read off the service on 26 December 2026.
// Left out: fluorine, where two of the twelve values are more than fluorite itself holds; platinum in %, with values
// above 1000; and gold in ppb below one, which no method of the time could find.
const OREGON = {
  Au: { Au_oz_T: OUNCE, Au_PPM_S: 1, Au_PPB: 0.001, Au_Percent: PERCENT }, Ag: { Ag_oz_T: OUNCE, Ag_PPM_S: 1, Ag_Percent: PERCENT },
  Cu: { Cu_Percent: PERCENT, Cu_PPM_S: 1 }, Pb: { Pb_Percent: PERCENT, Pb_PPM_S: 1 }, Zn: { Zn_Percent: PERCENT, Zn_PPM_S: 1 }, Ni: { Ni_Percent: PERCENT, Ni_PPM_S: 1 },
  Co: { Co_Percent: PERCENT, Co_PPM_S: 1 }, Hg: { Hg_Percent: PERCENT, Hg_lb_T: 500, Hg_oz_T: OUNCE, Hg_PPM_S: 1 }, Mn: { Mn_Percent: PERCENT, Mn_PPM_S: 1 }, Mo: { Mo_Percent: PERCENT, Mo_PPM_S: 1 },
  Cr: { Cr2O3_Percent: 0.6842 * PERCENT, Cr_Percent: PERCENT, Cr_PPM_S: 1 }, W: { WO3_Percent: 0.793 * PERCENT, W_Percent: PERCENT, W_PPM_S: 1 },
  U: { U3O8_Percent: 0.848 * PERCENT, U_Percent: PERCENT, U_PPM_S: 1 }, V: { V_Percent: PERCENT, V_PPM_S: 1 }, Sn: { Sn_Percent: PERCENT }, Sb: { Sb_Percent: PERCENT, Sb_PPM_S: 1 },
  As: { As_Percent: PERCENT, As_PPM_S: 1 }, Bi: { Bi_Percent: PERCENT, Bi_PPM_S: 1 }, Cd: { Cd_Percent: PERCENT, Cd_PPM_S: 1 }, Be: { BeO_Percent: 0.3603 * PERCENT, Be_Percent: PERCENT, Be_PPM_S: 1 },
  Ga: { Ga_Percent: PERCENT, Ga_PPM_S: 1 }, Te: { Te_Percent: PERCENT }, Se: { Se_Percent: PERCENT, Se_PPM_S: 1 }, Tl: { Tl_PPM_S: 1 }, Li: { Li_Percent: PERCENT },
  La: { La_Percent: PERCENT, La_PPM_S: 1 }, Ce: { Ce_Percent: PERCENT }, Pt: { Pt_oz_T: OUNCE }, Pd: { Pd_oz_T: OUNCE },
};
// The spectrograph told only the power of ten, in %: over 10, 10 to 1, and so on down.
const OREGON_RANGES = { 1: { kind: 'more', ppm: 100000 }, 2: [10000, 100000], 3: [1000, 10000], 4: [100, 1000], 5: [10, 100], 6: { kind: 'less', ppm: 10 } };
// Above these a figure in % is in another unit: nickel of the AQG sheets is in ppm, and no copper mineral of an ore holds 80%.
const OREGON_MOST = { Ni_Percent: 20, Cu_Percent: 80 };
// Gold and silver "in %" below one are assays in some other unit: sand and clay would be bonanza ore.
const OREGON_LEAST = { Au_Percent: 1, Ag_Percent: 1 };
// The AQG sheets have silver 200 times the gold, where all others have 3, and 158 ppm of it in plain chromite: it is not in ounces.
// No scan proves what it is in, so it is left out, and so is more than an ounce of gold there, which stands in silver's place.
const ODD_SHEETS = /^AQG-/;
const GOLD_LIMIT = 0.0004; // oz per ton, the least those sheets give
const PLATINUM_LIMIT = 0.0006; // oz per ton: the least the laboratory gives, and 54 samples have it for both metals
const OREGON_FIELDS = ['OBJECTID', 'DOGAMIPrime_ID', 'Date', 'Mine', 'Claim', 'Type', 'Description', 'PLSS_ID', ...Object.values(OREGON).flatMap((columns) => Object.keys(columns))];

// Read against the laboratory's own forms: N is written "Nil" there and L "Trace". BL is a form left blank.
function oregonReading(cell, column, times) {
  const v = text(cell);
  if (v === null) return null;
  const range = /^R([1-6])\b/i.exec(v);
  if (range) {
    const r = OREGON_RANGES[range[1]];
    return Array.isArray(r) ? { kind: 'range', ppm: r[0], ppm_to: r[1] } : { ...r };
  }
  if (/^(N|nil)$/i.test(v)) return { kind: 'nil' };
  if (/^(L|T|TR|trace)$/i.test(v)) return { kind: 'trace' };
  const m = /^([<>]?)\s*(\d+\.?\d*|\.\d+)$/.exec(v);
  if (!m || !(Number(m[2]) > 0) || (column === 'Au_PPB' && Number(m[2]) < 1)) return null;
  const ppm = Number(m[2]) * times;
  if (Number(m[2]) > OREGON_MOST[column] || Number(m[2]) < OREGON_LEAST[column]) return null;
  if (column === 'Au_oz_T' && Number(m[2]) <= GOLD_LIMIT) return less(ppm);
  if (/^P[td]_oz_T$/.test(column) && Number(m[2]) <= PLATINUM_LIMIT) return less(ppm);
  return ppm > 1e6 ? null : { kind: { '<': 'less', '>': 'more', '': 'value' }[m[1]], ppm };
}
const ORDER = ['value', 'more', 'range', 'less', 'trace', 'nil'];

// T37S R04W 22 SE: a township, a section, and sometimes the quarter of it; SWSE is the southwest quarter of the southeast one.
const OREGON_PLACE = /^T(\d{1,2})([NS]) R(\d{1,2})([EW]) (\d{1,2})(?: (?:[NS][EW])?([NS][EW]))?$/;

function readOregon(rows) {
  const ordinary = ordinaryWords(rows.map((p) => p.Description));
  const held = holders(rows.flatMap((p) => [p.Mine, p.Claim]));
  return rows.map((p) => {
    const byElement = {};
    for (const [element, columns] of Object.entries(OREGON)) {
      const results = Object.entries(columns).map(([column, times]) => oregonReading(p[column], column, times)).filter(Boolean);
      const values = results.filter((r) => r.kind === 'value').sort((a, b) => a.ppm - b.ppm);
      // Two figures that disagree threefold: one is in the wrong column, and the lower is the likelier.
      if (values.length > 1 && values.at(-1).ppm > 3 * values[0].ppm) byElement[element] = values[0];
      else if (results.length > 0) byElement[element] = results.sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind))[0];
    }
    // One figure of an ounce or more, the same for both metals, is that of the two together.
    if (byElement.Pt?.kind === 'value' && byElement.Pt.ppm >= OUNCE && byElement.Pt.ppm === byElement.Pd?.ppm) delete byElement.Pd;
    // More than 1% gold is bullion or amalgam, whatever the note says.
    if (ODD_SHEETS.test(p.DOGAMIPrime_ID)) {
      delete byElement.Ag;
      if (byElement.Au?.ppm > OUNCE) delete byElement.Au;
    }
    // Black sand is what running water leaves of much more gravel; a channel cut through a beach is the ground itself.
    const blackSand = /^(?:(?:fine|coarse|dark),? )*black sand/i.test(text(p.Description) ?? '') && !/channel|trench/i.test(p.Type + ' ' + p.Description);
    const treated = blackSand || workedUp(p.Type, p.Description) || byElement.Au?.ppm > 1e4;
    // Gold in "ppm" of an amalgam is a figure of the amalgam, in whatever unit.
    if (treated && text(p.Au_PPM_S)) delete byElement.Au;
    const m = OREGON_PLACE.exec(text(p.PLSS_ID) ?? '');
    return {
      number: text(p.DOGAMIPrime_ID) ?? 'row ' + p.OBJECTID, name: null, medium: treated ? 'concentrate' : 'rock', place: m?.[6] ? 'quarter' : 'section',
      site: joined([siteName(p.Mine, held), siteName(p.Claim, held)]), details: joined([describe(p.Type, ordinary), describe(p.Description, ordinary)?.slice(0, 300)]), collected: Number.isFinite(p.Date) && p.Date !== null ? String(new Date(p.Date).getUTCFullYear()) : null,
      // The keys of land.section, without its state and meridian: 370S0040W, section 22.
      township: m ? m[1].padStart(2, '0') + '0' + m[2] + m[3].padStart(3, '0') + '0' + m[4] : null, section: m ? m[5].padStart(2, '0') : null, quarter: m?.[6] ?? null,
      byElement,
    };
  });
}

// ---------------------------------------------------------------- storing

// Two sources give the same analysis: New Mexico copied some of Earth MRI. Either the sampler's number is the same within a
// kilometre and most figures agree, or nearly all of ten figures or more agree at the same spot, whatever the number.
async function markRepeats(db) {
  const plain = (column) => `regexp_replace(upper(${column}), '[^A-Z0-9]', '', 'g')`;
  const alike = (part) => `abs(v.ppm - w.ppm) <= ${part} * greatest(v.ppm, w.ppm)`;
  await db.query(
    `UPDATE geo.assay a SET repeats = x.yes
       FROM (SELECT n.id, EXISTS (
               SELECT 1 FROM geo.assay e CROSS JOIN LATERAL (
                        SELECT count(*) AS shared, count(*) FILTER (WHERE ${alike(0.05)}) AS near, count(*) FILTER (WHERE ${alike(0.02)}) AS same
                          FROM geo.assay_value v JOIN geo.assay_value w USING (mineral_code) WHERE v.assay_id = n.id AND w.assay_id = e.id AND v.kind = 'value' AND w.kind = 'value') f
                WHERE e.source_code = 'assays_emri' AND e.geom && ST_Expand(n.geom, 0.015) AND ST_DWithin(e.geom::geography, n.geom::geography, 1000)
                  AND ((${plain('e.name')} = ${plain('n.name')} AND f.near >= 0.6 * f.shared)
                       OR (${plain('e.name')} || 'AVG' = ${plain('n.name')} AND ST_DWithin(e.geom::geography, n.geom::geography, 200)) -- the mean of two runs
                       OR (f.shared >= 10 AND f.same >= 0.9 * f.shared AND ST_DWithin(e.geom::geography, n.geom::geography, 50)))) AS yes
               FROM geo.assay n WHERE n.source_code = 'assays_nm') x
      WHERE x.id = a.id AND a.repeats <> x.yes`
  );
}

// What is high for each mineral, among the values found in these analyses. Too few say nothing.
const LEAST_FOR_LEVELS = 20;
async function setLevels(db) {
  await db.query('DELETE FROM app.assay_level');
  await db.query(
    `INSERT INTO app.assay_level (mineral_code, analyses, high, top)
     SELECT v.mineral_code, count(*), percentile_disc(0.75) WITHIN GROUP (ORDER BY v.ppm), percentile_disc(0.95) WITHIN GROUP (ORDER BY v.ppm)
       FROM geo.assay_value v JOIN geo.assay a ON a.id = v.assay_id
      WHERE v.kind IN ('value', 'more') AND a.medium <> 'concentrate' AND NOT a.repeats GROUP BY 1 HAVING count(*) >= $1`,
    [LEAST_FOR_LEVELS]
  );
}

// The same analysis among the samples of geochem.js: three elements or more agree within 1%, less than a kilometre away.
const ALIKE = ['au', 'ag', 'cu', 'la', 'ce', 'y', 'f'];
// Worked out again whenever either side is replaced: at each load here, and by geochem.js.
async function markInSamples(db) {
  await db.query(
    `UPDATE geo.assay a SET in_samples = x.yes
       FROM (SELECT n.id, EXISTS (
               SELECT 1 FROM geo.sample s WHERE s.geom && ST_Expand(n.geom, 0.015) AND ST_DWithin(s.geom::geography, n.geom::geography, 1000)
                  AND ${ALIKE.map((c) => `coalesce(abs(s.${c} - (n.figures->>'${c}')::float8) <= 0.01 * s.${c}, false)::int`).join(' + ')} >= 3) AS yes
               FROM geo.assay n) x
      WHERE x.id = a.id AND a.in_samples <> x.yes`
  );
}

function numbered(samples) {
  const seen = new Map();
  return samples.map((s) => {
    const number = text(s.number) ?? 'unnamed';
    const times = (seen.get(number) ?? 0) + 1;
    seen.set(number, times);
    return { ...s, number: times > 1 ? number + '#' + times : number };
  });
}

// Replaces what one source gave. `mark` tells an unchanged file the next time.
async function store(db, code, { read, samples, mark, about, warnings = [] }, finish) {
  const states = await coveredStates(db);
  const rows = numbered(samples).map(({ byElement, ...s }) => ({
    number: s.number, name: text(s.name), medium: s.medium, place: s.place, site: text(s.site), details: text(s.details), collected: s.collected,
    x: Number.isFinite(s.x) ? s.x : null, y: Number.isFinite(s.y) ? s.y : null, srid: s.srid ?? 4326, township: s.township ?? null, section: s.section ?? null, quarter: s.quarter ?? null,
    found: minerals(byElement), alike: Object.fromEntries(ALIKE.map((c) => [c, byElement[c[0].toUpperCase() + c.slice(1)]]).filter(([, r]) => found(r)).map(([c, r]) => [c, r.ppm])),
  })).filter((s) => s.found.length > 0);
  await db.query('DROP TABLE IF EXISTS pg_temp.stage_assay');
  await db.query(
    `CREATE TEMP TABLE stage_assay (number text, name text, medium text, place text, site text, details text, collected text, state text,
            township text, section text, quarter text, found jsonb, alike jsonb, geom geometry(Point, 4326))`
  );
  for (let i = 0; i < rows.length; i += 2000) {
    await db.query(
      `INSERT INTO stage_assay (number, name, medium, place, site, details, collected, township, section, quarter, found, alike, geom)
       SELECT number, name, medium, place, site, details, collected, township, section, quarter, found, alike,
              CASE WHEN x BETWEEN -180 AND 180 AND y BETWEEN -90 AND 90 AND (x, y) <> (0, 0) THEN ST_Transform(ST_SetSRID(ST_MakePoint(x, y), srid), 4326) END
         FROM jsonb_to_recordset($1::jsonb) AS t (number text, name text, medium text, place text, site text, details text, collected text,
              x float8, y float8, srid int, township text, section text, quarter text, found jsonb, alike jsonb)`,
      [JSON.stringify(rows.slice(i, i + 2000)).replaceAll('\\u0000', '')]
    );
  }
  // Oregon has one meridian, so township, range and section name one place. The middle of the quarter lies halfway from the middle to its corner.
  await db.query(
    `UPDATE stage_assay a SET geom = CASE WHEN a.quarter IS NULL THEN s.middle ELSE ST_SetSRID(ST_MakePoint(
              ST_X(s.middle) + s.wide * CASE right(a.quarter, 1) WHEN 'E' THEN 0.25 ELSE -0.25 END, ST_Y(s.middle) + s.high * CASE left(a.quarter, 1) WHEN 'N' THEN 0.25 ELSE -0.25 END), 4326) END
       FROM (SELECT DISTINCT ON (1, 2) substr(plss_id, 6, 9) AS township, lpad(label, 2, '0') AS section, ST_Centroid(geom) AS middle,
                    ST_XMax(geom) - ST_XMin(geom) AS wide, ST_YMax(geom) - ST_YMin(geom) AS high
               FROM land.section WHERE starts_with(plss_id, 'OR330') ORDER BY 1, 2, ST_Area(geom) DESC) s
      WHERE a.township IS NOT NULL AND s.township = a.township AND s.section = a.section`
  );
  const lost = (await db.query('WITH gone AS (DELETE FROM stage_assay WHERE geom IS NULL RETURNING 1) SELECT count(*)::int AS n FROM gone')).rows[0].n;
  await cutToStates(db, 'stage_assay', states, await nearStates(db));
  const result = await inTransaction(db, async () => {
    const before = (await db.query('SELECT count(*)::int AS n FROM geo.assay WHERE source_code = $1', [code])).rows[0].n;
    const kept = (await db.query('SELECT count(*)::int AS n FROM stage_assay')).rows[0].n;
    if (kept === 0) throw new Error('stopped: no analysis lies in the covered states. Nothing was changed.');
    if (kept < before / 2) throw new Error('stopped: only ' + say(kept) + ' usable analyses were found, against ' + say(before) + ' in the last sync. Nothing was changed.');
    await db.query('DELETE FROM geo.assay WHERE source_code = $1', [code]);
    await db.query(
      `INSERT INTO geo.assay (source_code, number, name, medium, place, site, details, collected, state, figures, geom)
       SELECT $1, number, name, medium, place, site, details, collected, state, alike, geom FROM stage_assay`, [code]
    );
    await db.query(
      `INSERT INTO geo.assay_value (assay_id, mineral_code, kind, ppm, ppm_to, parts)
       SELECT a.id, v.mineral, v.kind, v.ppm, v.ppm_to, v.parts
         FROM stage_assay s JOIN geo.assay a ON a.source_code = $1 AND a.number = s.number
              CROSS JOIN LATERAL jsonb_to_recordset(s.found) AS v (mineral text, kind text, ppm float8, ppm_to float8, parts smallint)`, [code]
    );
    await db.query('ANALYZE geo.assay');
    await db.query('ANALYZE geo.assay_value');
    await markRepeats(db);
    await markInSamples(db);
    await setLevels(db);
    if (mark) await db.query('INSERT INTO meta.release (source_code, mark) VALUES ($1, $2) ON CONFLICT (source_code) DO UPDATE SET mark = EXCLUDED.mark, loaded_at = now()', [code, mark]);
    const t = (await db.query('SELECT count(*) FILTER (WHERE in_samples)::int AS known, count(*) FILTER (WHERE repeats)::int AS repeats FROM geo.assay WHERE source_code = $1', [code])).rows[0];
    const merged = {
      read, new: Math.max(kept - before, 0), noShape: lost,
      message: (about ? about + ' ' : '') + say(kept) + ' analyses in or near the covered states.' + (t.known > 0 ? ' ' + say(t.known) + ' are among the USGS samples too.' : '') +
        (t.repeats > 0 ? ' ' + say(t.repeats) + ' repeat one of Earth MRI and are not shown.' : '') + (lost > 0 ? ' ' + say(lost) + ' have no usable place and were left out.' : ''),
      warnings,
    };
    await finish(merged);
    return merged;
  });
  await db.query('DROP TABLE stage_assay').catch(() => {});
  await db.query('ANALYZE geo.assay').catch(() => {});
  await db.query('ANALYZE geo.assay_value').catch(() => {});
  return result;
}

const needStates = async (db) => {
  if ((await db.query('SELECT 1 FROM land.state LIMIT 1')).rowCount === 0) throw new Error('load the state boundaries first: npm run sync -- states');
};

// Nothing to do when the source is as it was, and so are the rules here.
async function unchanged(db, code, mark) {
  const last = (await db.query('SELECT r.mark, (SELECT rows_read FROM meta.sync_run s WHERE s.source_code = $1 AND s.status IN (\'ok\', \'warning\') ORDER BY id DESC LIMIT 1) AS read FROM meta.release r WHERE r.source_code = $1', [code])).rows[0];
  return last && last.mark === mark ? { read: last.read ?? 0, message: 'The source has not changed since the last sync, so it was not read again.' } : null;
}

const syncEmri = (client) => (db) => recordSync(db, 'assays_emri', async (source, runId, { finish }) => {
  await needStates(db);
  const release = await client.earthMri();
  // Another state to cover, or another distance, needs other rows of the same file.
  const mark = [release.md5, RULES, [...await coveredStates(db)].sort().join(','), await nearStates(db)].join(' ');
  const same = await unchanged(db, 'assays_emri', mark);
  if (same) return same;
  const { read, samples } = readEmri(await client.download(release));
  await stopIfShrunk(db, 'assays_emri', read);
  return store(db, 'assays_emri', { read, samples, mark, about: release.version ? 'Version ' + release.version + ':' : null }, finish);
});

const syncNewMexico = ({ read: download = createDownloader('New Mexico Bureau of Geology').read } = {}) => (db) => recordSync(db, 'assays_nm', async (source, runId, { finish }) => {
  await needStates(db);
  const { read, samples, doubtful } = readNewMexico(await download(source.url));
  await stopIfShrunk(db, 'assays_nm', read);
  return store(db, 'assays_nm', { read, samples, warnings: doubtful > 0 ? ['The gold of ' + say(doubtful) + ' samples was left out: its unit is not certain.'] : [] }, finish);
});

const syncOregon = (db, arcgis, { onProgress = () => {} } = {}) => recordSync(db, 'assays_or', async (source, runId, { finish, progress }) => {
  if ((await db.query("SELECT 1 FROM land.section WHERE starts_with(plss_id, 'OR330') LIMIT 1")).rowCount === 0) throw new Error('load the grid first: npm run sync -- grid');
  const counted = await arcgis.count(source.url);
  await stopIfShrunk(db, 'assays_or', counted);
  const rows = [];
  const { vanished } = await arcgis.readLayer(source.url, {
    fields: OREGON_FIELDS, returnGeometry: false, plainTable: true, pageSize: 1000,
    onPage: async (page) => {
      rows.push(...page.map((f) => f.properties));
      await progress(rows.length, counted);
      onProgress(rows.length, counted);
    },
  });
  if (vanished.length > 0 || rows.length < counted) throw new Error('stopped: ' + say(counted - rows.length) + ' of ' + say(counted) + ' listed records could not be read. Nothing was changed.');
  return store(db, 'assays_or', { read: rows.length, samples: readOregon(rows) }, finish);
});

module.exports = { syncEmri, syncNewMexico, syncOregon, readEmri, readNewMexico, readOregon, markInSamples, unchanged };
