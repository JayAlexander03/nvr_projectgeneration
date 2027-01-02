// The legal description of a set of 40-acre cells, as BLM writes one: meridian, township, range, section,
// then lots and aliquot parts (S1/2NE1/4, SE1/4NW1/4), and the counties it lies in.
//
// Only what BLM names is written as exact. Ground the app divided itself, because BLM has no cells there, is
// called approximate, and a piece without a quarter has no description at all, which is said.
'use strict';

// By the number in BLM's township ids.
const MERIDIANS = {
  '06': 'Sixth Principal Meridian', '08': 'Boise Meridian', 14: 'Gila and Salt River Meridian', 15: 'Humboldt Meridian', 20: 'Montana Principal Meridian',
  21: 'Mount Diablo Meridian', 22: 'Navajo Meridian', 23: 'New Mexico Principal Meridian', 26: 'Salt Lake Meridian', 27: 'San Bernardino Meridian',
  30: 'Uintah Special Meridian', 31: 'Ute Meridian', 33: 'Willamette Meridian', 34: 'Wind River Meridian',
};
const FRACTION = { 0: '', 1: ' 1/4', 2: ' 1/2', 3: ' 3/4' };
const QUARTERS = ['NE', 'NW', 'SW', 'SE']; // in the order BLM lists them
const HALVES = { N: ['NE', 'NW'], S: ['SE', 'SW'], E: ['NE', 'SE'], W: ['NW', 'SW'] };
const WHOLE_FROM = 30; // acres: a quarter-quarter has 40, and one well short of that is only part of it
const WHOLE_TO = 50; // a larger one is not what its label says

const meridianOf = (plss) => MERIDIANS[plss.slice(2, 4)] ?? 'meridian ' + plss.slice(2, 4) + ' of BLM';

// Filed by BLM under a number that is not its place: 87 acres of T21N R7.5E in California.
const MISNUMBERED = { CA210210N0720E0: 'CA210210N0072E0' };

// 'T. 26 N., R. 48 E.' of NV210260N0480E0. The last sign tells apart townships of one name, so it is said.
function townshipOf(plss) {
  if (plss in MISNUMBERED) return townshipOf(MISNUMBERED[plss]) + ' (' + plss + ' of BLM, a wrong number: check the plat)';
  const m = /^[A-Z]{2}\d{2}(\d{3})(\d)([NS])(\d{3})([0-9A-Z])([EW])(.)$/.exec(plss);
  if (!m || !(m[2] in FRACTION)) return 'township ' + plss + ' of BLM';
  const range = Number(m[4]) + (FRACTION[m[5]] ?? m[5]);
  const plain = m[7] === '0' && m[5] in FRACTION;
  return 'T. ' + Number(m[1]) + FRACTION[m[2]] + ' ' + m[3] + '., R. ' + range + ' ' + m[6] + '.' + (plain ? '' : ' (' + plss + ' of BLM)');
}

// 'sec. 1' of a section id and its label; `part` is what follows the township in the id, as SN010.
// `shared`: BLM has another piece of the same section on record, mostly a surveyed and an unsurveyed one.
function sectionOf(section, plss, label, surveyed, shared = false) {
  const part = section.slice(plss.length);
  const number = /(\d+)([A-Z]?)$/.exec(label ?? '');
  const kind = part.slice(0, 2);
  const open = surveyed ? '' : ' (not surveyed)';
  if (!number || (kind !== 'PB' && !/^(UP ?)?\d+[A-Z]?$/.test(label)) || ['UN', 'MW', 'OT'].includes(kind)) return 'division ' + part.replace(/^:/, '') + ' of BLM' + open;
  const what = kind === 'PB' ? 'protraction block ' : 'sec. ';
  // Some thirty labels name another section than the id does, and there the id fits the place.
  const byId = /^[A-Z]{2}(\d{2})0?$/.exec(part);
  const piece = shared ? ' (one of several pieces BLM has of it)' : '';
  if (byId && Number(byId[1]) !== Number(number[1])) return what + Number(byId[1]) + ' (labelled ' + label + ' by BLM: check the plat)' + piece + open;
  const name = what + Number(number[1]) + number[2];
  // BLM has some sections in several pieces, told apart by the end of the id.
  return name + (/^[A-Z]{2}\d{2}0?$/.test(part) ? '' : ' (' + part + ' of BLM)') + piece + open;
}

// 'SENW' as 'SE1/4NW1/4', 'N2NWSW' as 'N1/2NW1/4SW1/4'; null for anything else.
function aliquot(label) {
  if (!/^(?:[NS][EW]|[NSEW]2)+$/.test(label)) return null;
  return label.match(/[NS][EW]|[NSEW]2/g).map((p) => (p[1] === '2' ? p[0] + '1/2' : p + '1/4')).join('');
}

// Every larger part of a section made of whole quarter-quarters, the largest first: [name, its quarter-quarters].
const inQuarters = (small, large) => large.flatMap((q) => small.map((s) => s + q));
const PARTS = [
  ...Object.keys(HALVES).map((h) => [h + '1/2', inQuarters(QUARTERS, HALVES[h])]),
  ...QUARTERS.map((q) => [q + '1/4', inQuarters(QUARTERS, [q])]),
  // N1/2N1/2, W1/2E1/2 and the like: strips from side to side.
  ...['NN', 'SN', 'NS', 'SS', 'EE', 'WE', 'EW', 'WW'].map(([a, b]) => [a + '1/2' + b + '1/2', inQuarters(HALVES[a], HALVES[b])]),
  ...QUARTERS.flatMap((q) => Object.keys(HALVES).map((h) => [h + '1/2' + q + '1/4', inQuarters(HALVES[h], [q])])),
  ...QUARTERS.flatMap((q) => QUARTERS.map((s) => [aliquot(s + q), [s + q]])),
];
const place = (qq) => QUARTERS.indexOf(qq.slice(2)) * 4 + QUARTERS.indexOf(qq.slice(0, 2));

// Whole quarter-quarters joined into the fewest usual parts: NENE, NWNE, SENE, SWNE -> NE1/4.
function join(labels) {
  const left = new Set(labels);
  const found = [];
  for (const [name, cells] of PARTS) {
    if (!cells.every((c) => left.has(c))) continue;
    for (const c of cells) left.delete(c);
    found.push({ name, at: Math.min(...cells.map(place)) });
  }
  return found.sort((a, b) => a.at - b.at).map((f) => f.name);
}

const isQuarterQuarter = (label) => /^(?:[NS][EW]){2}$/.test(label);
const acresText = (n) => (n < 10 ? Math.round(n * 10) / 10 : Math.round(n)).toLocaleString('en-US') + ' acres';
const list = (words) => (words.length < 2 ? words.join('') : words.slice(0, -1).join(', ') + ' and ' + words.at(-1));

// The parts of one section. `cells`: { label, acres, approximate, split, outside, scattered, regular, quarter }.
// `split`: another cell of the section bears the same label. `outside`: a real part of it lies in another section, and `scattered`: it is in
// pieces apart; BLM has such cells under a plain label. `regular`: the section is its 16 quarter-quarters and nothing else, so short ones are whole.
// `quarter`: where in the section its middle lies. `all`: they are every cell the section has.
function partsOf(cells, all) {
  const lots = [];
  const whole = { exact: [], approximate: [] };
  const other = { exact: [], approximate: [] };
  let nameless = 0;
  for (const c of cells) {
    const into = c.approximate ? 'approximate' : 'exact';
    const [, label, piece] = /^(.*?)(?: \((\w+)\))?$/.exec(c.label ?? '');
    const lot = /^(?:Lot |L)(\w+)$/.exec(label);
    const of = piece ? ' (piece ' + piece + ' of BLM)' : '';
    const named = lot ? 'lot ' + lot[1] : aliquot(label);
    if (named && !c.approximate && (c.outside || (!lot && (c.scattered || (isQuarterQuarter(label) && c.acres >= WHOLE_TO))))) {
      other.exact.push(named + ' by the label of BLM only (the cell covers ' + acresText(c.acres) + (c.outside ? ', some or all in another section' : '') + ': see the outline)');
    }
    // Old lots of California are numbered anew in each quarter.
    else if (lot && piece) other.exact.push(named + (c.quarter ? ' in the ' + c.quarter + '1/4' : '') + ' (' + piece + ' in the data of BLM)');
    else if (lot) lots.push(lot[1]);
    else if (isQuarterQuarter(label) && !piece && !c.split && (c.acres >= WHOLE_FROM || (c.regular && !c.approximate))) whole[into].push(label);
    else if (aliquot(label)) other[into].push((isQuarterQuarter(label) ? 'part of ' : '') + aliquot(label) + of);
    else nameless += c.acres;
  }
  if (all && !cells.some((c) => c.approximate || c.outside)) return ['all'];
  const natural = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const rough = [...join(whole.approximate), ...other.approximate.sort()];
  return [
    lots.length > 0 ? (lots.length === 1 ? 'lot ' : 'lots ') + list(lots.sort(natural)) : null,
    ...join(whole.exact), ...other.exact.sort(),
    rough.length > 0 ? 'approximately ' + list(rough) : null,
    nameless > 0 ? 'about ' + acresText(nameless) + ' without a description, see the outline' : null,
  ].filter(Boolean);
}

const cellText = (c) => partsOf([c], false).join(', ');

// `cells`: as above, with plss, section, sectionLabel, surveyed, shared (see sectionOf) and sectionCells, how many cells the section has.
// Gives every cell its `legal`, and the whole: `meridian`, `legal`, and `sections`, for each a `text` that stands alone and a `short` one without its parts.
function describe(cells) {
  const bySection = new Map();
  for (const c of cells) bySection.set(c.section, [...(bySection.get(c.section) ?? []), c]);
  const groups = [...bySection.values()].map((own) => {
    const [c] = own;
    const undivided = c.section === c.plss; // a township BLM has no sections for
    const township = townshipOf(c.plss);
    const name = undivided ? 'not divided into sections' : sectionOf(c.section, c.plss, c.sectionLabel, c.surveyed, c.shared);
    for (const x of own) x.legal = township + ', ' + name + ', ' + cellText(x);
    return { plss: c.plss, section: c.section, number: Number(/\d+/.exec(c.sectionLabel ?? '')?.[0] ?? 999), township, meridian: meridianOf(c.plss), name, text: name + ', ' + partsOf(own, own.length === c.sectionCells && !c.shared).join(', ') };
  }).sort((a, b) => (a.plss < b.plss ? -1 : a.plss > b.plss ? 1 : a.number - b.number || (a.section < b.section ? -1 : 1)));
  const meridians = [...new Set(groups.map((g) => g.meridian))];
  const townships = [];
  for (const g of groups) {
    const last = townships.at(-1);
    if (last?.plss === g.plss) last.texts.push(g.text);
    else townships.push({ plss: g.plss, meridian: g.meridian, township: g.township, texts: [g.text] });
  }
  let said = null;
  const legal = townships.map((t) => {
    const head = t.meridian === said ? '' : t.meridian + ', ';
    said = t.meridian;
    return head + t.township + ', ' + t.texts.join('; ');
  }).join('; ');
  return { meridian: meridians.join('; '), legal, sections: groups.map((g) => ({ text: g.township + ', ' + g.text, short: g.township + ', ' + g.name })) };
}

// What `describe` needs to know of the cells of a candidate, by cell id.
async function readPlaces(db, id) {
  const { rows } = await db.query(
    `SELECT q.qq_id AS id, q.plss_id AS plss, s.label AS "sectionLabel", coalesce(s.is_surveyed, false) AS surveyed, n.cells AS "sectionCells", n.regular,
            s.section_id IS NOT NULL AND ST_Area(ST_Intersection(q.geom, s.geom)) < 0.95 * ST_Area(q.geom) AS outside,
            (SELECT count(*) FROM ST_Dump(q.geom) p WHERE ST_Area(p.geom) > 0.05 * ST_Area(q.geom)) > 1 AS scattered,
            EXISTS (SELECT 1 FROM land.section o WHERE o.plss_id = q.plss_id AND o.section_id <> q.section_id AND left(o.section_id, length(q.plss_id) + 2) IN (q.plss_id || 'SN', q.plss_id || 'UP')
                       AND substr(q.section_id, length(q.plss_id) + 1, 2) IN ('SN', 'UP') AND substr(o.section_id, length(q.plss_id) + 3, 2) = substr(q.section_id, length(q.plss_id) + 3, 2)) AS shared,
            CASE WHEN ST_Y(ST_Centroid(q.geom)) >= ST_Y(ST_Centroid(ST_Envelope(s.geom))) THEN 'N' ELSE 'S' END || CASE WHEN ST_X(ST_Centroid(q.geom)) >= ST_X(ST_Centroid(ST_Envelope(s.geom))) THEN 'E' ELSE 'W' END AS quarter,
            EXISTS (SELECT 1 FROM land.quarter_quarter o WHERE o.section_id = q.section_id AND o.label = q.label AND o.qq_id <> q.qq_id AND o.acres >= 1) AS split
       FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) LEFT JOIN land.section s USING (section_id)
       JOIN LATERAL (SELECT count(*)::int AS cells, count(*) = 16 AND count(DISTINCT o.label) FILTER (WHERE NOT o.is_approximate AND o.label ~ '^([NS][EW]){2}$') = 16 AS regular FROM land.quarter_quarter o WHERE o.section_id = q.section_id) n ON true
      WHERE x.candidate_id = $1`,
    [id]
  );
  // Of a section in several pieces the quarter cannot be told from one of them.
  return new Map(rows.map(({ id: cell, ...r }) => [cell, r.shared ? { ...r, quarter: null } : r]));
}

// The lines of the Census Bureau are no survey. A county counts from 5 percent of a cell, a strip of 20 metres;
// another one up to 200 metres away is named as near, for a claim recorded in the wrong county is no good.
const COUNTY_FROM = 0.05;
const NEAR_METRES = 200;
// { all: [names, the most ground first], near: [names], cells: Map of cell id -> [names] }; null before the counties are loaded.
async function readCounties(db, id) {
  if (!(await db.query('SELECT EXISTS (SELECT 1 FROM land.county) AS yes')).rows[0].yes) return null;
  const { rows } = await db.query(
    // Cut to the surroundings first: over a long straight side a distance on the globe is measured to its curve, not to the line.
    `WITH near AS MATERIALIZED (
       SELECT z.* FROM app.candidate d
         CROSS JOIN LATERAL (SELECT k.name || ', ' || k.state AS name, ST_Intersection(k.geom, ST_Expand(d.geom, 0.01)) AS geom
                               FROM land.county k WHERE ST_Intersects(k.geom, ST_Expand(d.geom, 0.01))) z
        WHERE d.id = $1 AND ST_DWithin(z.geom::geography, d.geom::geography, ${NEAR_METRES}))
     SELECT n.name, x.qq_id AS cell, s.share, q.acres::float8 * s.share AS acres
       FROM near n CROSS JOIN app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id)
       CROSS JOIN LATERAL (SELECT CASE WHEN ST_Covers(n.geom, q.geom) THEN 1 ELSE ST_Area(ST_Intersection(n.geom, q.geom)) / nullif(ST_Area(q.geom), 0) END::float8 AS share) s
      WHERE x.candidate_id = $1 ORDER BY n.name, x.qq_id`,
    [id]
  );
  const total = new Map();
  const cells = new Map();
  for (const r of rows.filter((x) => x.share >= COUNTY_FROM).sort((a, b) => b.share - a.share)) {
    total.set(r.name, (total.get(r.name) ?? 0) + r.acres);
    cells.set(r.cell, [...(cells.get(r.cell) ?? []), r.name]);
  }
  const all = [...total].sort((a, b) => b[1] - a[1]).map(([name]) => name);
  return { all, near: [...new Set(rows.map((r) => r.name))].filter((name) => !total.has(name)), cells };
}

module.exports = { describe, aliquot, join, townshipOf, sectionOf, readPlaces, readCounties };
