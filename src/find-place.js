// Finding a township or a section by its name, as the app and the geologist write it: 'T33N R53E', '33N 53E sec 21',
// 'Section 21, T33N R53E, NV', 'NE quarter of section 21, T33N R53E'. The same name lies in several states and meridians, so all of them are told, nearest first.
'use strict';

const { quartersOf } = require('./quarters');
const { townshipName } = require('./tiles');

const STATES = 'AZ|CA|CO|ID|MT|NM|NV|OR|UT|WA|WY';
const NUMBER = '0*(\\d*\\.?\\d+A?)';
const TOWNSHIP = new RegExp('(?:^|[^A-Z0-9.])(?:TOWNSHIP|TWP|T)?\\s*\\.?\\s*' + NUMBER + '\\s*(N|S)(?:ORTH|OUTH)?[\\s,;./-]*(?:RANGE|RGE|RNG|R)?\\s*\\.?\\s*' + NUMBER + '\\s*(E|W)(?:AST|EST)?(?: ?(?:[NS](?! *HALF|\\.)|AE|[AB]))?(?![A-Z0-9])');
const STATE_NAMES = { ARIZONA: 'AZ', CALIFORNIA: 'CA', COLORADO: 'CO', IDAHO: 'ID', MONTANA: 'MT', 'NEW MEXICO': 'NM', NEVADA: 'NV', OREGON: 'OR', UTAH: 'UT', WASHINGTON: 'WA', WYOMING: 'WY' };
const STATE = new RegExp('(?:^|[^A-Z0-9])(' + STATES + ')(?![A-Z0-9])');
// The range first: 'R53E T33N'.
const RANGE_FIRST = /\b(?:RANGE|RGE|RNG|R)\s*\.?\s*(\d*\.?\d+)\s*(E|W)(?:AST|EST)?[\s,;./-]*(?:TOWNSHIP|TWP|T)\s*\.?\s*(\d*\.?\d+)\s*(N|S)(?:ORTH|OUTH)?(?![A-Z0-9])/;
const SECTION = /^(?:SECTION|SEC|S)?[\s.]*0*(\d{1,2}[A-Z]?)$/;
// The meridians of the 11 states, by BLM's number.
const MERIDIANS = {
  '06': 'Sixth Principal', '08': 'Boise', 14: 'Gila and Salt River', 15: 'Humboldt', 20: 'Montana', 21: 'Mount Diablo', 22: 'Navajo', 23: 'New Mexico',
  26: 'Salt Lake', 27: 'San Bernardino', 30: 'Uintah', 31: 'Ute', 33: 'Willamette', 34: 'Wind River',
};

// How the common ones are written for short.
const SHORT = { 'MDB?&?M': '21', 'SBB?&?M': '27', 'NMP ?M': '23', 'G&?SRB?&?M': '14', 'SLB?&?M': '26', WM: '33', BM: '08', HM: '15', '(?:6TH|SIXTH) ?P ?M': '06', 'MP ?M': '20' };
const MERIDIAN = [...Object.entries(MERIDIANS).map(([code, name]) => [(code === '06' ? '(?:6TH|SIXTH) PRINCIPAL' : name.toUpperCase()) + '(?: PRINCIPAL| SPECIAL)?(?: BASE(?: LINE)? AND)? MERIDIAN', code]), ...Object.entries(SHORT)]
  .map(([pattern, code]) => [new RegExp('(?:^|[^A-Z0-9])(?:(?:OF )?THE )?(?:' + pattern + ')(?![A-Z0-9])'), code]);
const COUNTY = /(?<![A-Z0-9])(?:(?!(?:SEC|SECTION|OF|THE|Q|QUARTER|QTR|HALF|LOTS?|NE|NW|SE|SW)(?![A-Z]))[A-Z]+ ){1,3}COUNTY(?![A-Z])/;

// Parts of a section. 'E½NE¼' is the east half of the NE quarter: the last word is the one that counts.
const CORNER = '(?:NE|NW|SE|SW|NORTH ?EAST|NORTH ?WEST|SOUTH ?EAST|SOUTH ?WEST)(?: *(?:QUARTER|QTR|Q)(?![A-Z])|4(?!\\d))?';
const HALF = '(?:NORTH|SOUTH|EAST|WEST|[NSEW]) *(?:HALF|H(?![A-Z]))|[NEW]2(?!\\d)';
const PART = '(?:' + HALF + '|' + CORNER + ')';
const PARTS = new RegExp('(?<![A-Z0-9.])' + PART + '(?:(?:[\\s,;&.]|(?<![A-Z])(?:AND|OF(?: THE)?)(?![A-Z]))*' + PART + ')*(?![A-Z0-9])(?: *OF(?: THE)?(?![A-Z]))?', 'g');
const LOTS = /(?<![A-Z0-9])LOTS? *\d+(?:(?: *[,&-] *| (?:AND|TO|THROUGH) )\d+(?![A-Z0-9]))*/;

// What the text names, or null where it names no township. A text with anything else in it may be the name of a claim.
// `part`: it names a part that is not a quarter: a half, a lot, a quarter of a quarter, or several.
function parsePlace(text) {
  const said = String(text ?? '').toUpperCase()
    .replace(/(\d)\s*(?:1\/2|½)(?!\d)/g, '$1.5').replace(/([EW])\s*(?:1\/4|¼|\/4)(?!\d)/g, '$1 Q ').replace(/([NSEWH])\s*(?:1\/2|½|\/2)(?!\d)/g, '$1 HALF ')
    .replace(RANGE_FIRST, 'T$3$4 R$1$2');
  const t = TOWNSHIP.exec(said);
  if (!t) return null;
  const tidy = (s) => s.replace(/^[\s,;.:-]+|[\s,;:.-]+$/g, '');
  let rest = tidy(said.slice(0, t.index) + ' ' + said.slice(t.index + t[0].length))
    .replace(/(?<![A-Z0-9])([A-Z])\.(?=[A-Z&]|\s|$|[,;])/g, '$1').replace(/ & /g, ' AND ').replace(/(?<![A-Z0-9])MT\.? (?=DIABLO)/, 'MOUNT ');
  const [taken, meridian = null] = MERIDIAN.find(([pattern]) => pattern.test(rest)) ?? [];
  if (taken) rest = tidy(rest.replace(taken, ' '));
  rest = tidy(rest.replace(COUNTY, ' '));
  for (const [name, code] of Object.entries(STATE_NAMES)) rest = rest.replace(new RegExp('(^|[^A-Z0-9])' + name + '(?![A-Z0-9])'), '$1' + code);
  const state = STATE.exec(rest)?.[1] ?? null;
  if (state) rest = tidy(rest.replace(STATE, ' '));
  const place = { township: t[1] + t[2] + t[3] + t[4], state, meridian };
  if (rest === '') return { ...place, section: null, quarter: null, part: false };

  const hasLots = LOTS.test(rest);
  if (hasLots) rest = rest.replace(LOTS, ' ');
  // 'S2' is section 2, unless a section is named beside it.
  if (/(?<![A-Z0-9])(?:SEC|SECTION)[\s.]*\d/.test(rest)) rest = rest.replace(/(?<![A-Z0-9])S2(?!\d)/g, 'S HALF');
  const runs = rest.match(PARTS) ?? [];
  const words = runs.flatMap((run) => run.match(new RegExp(PART, 'g')));
  rest = tidy(rest.replace(PARTS, ' ')).replace(/^(?:OF|THE|AND)(?: THE)? | (?:OF|AND)$/g, '');
  const section = rest === '' ? null : SECTION.exec(tidy(rest))?.[1];
  if (section === undefined) return null;
  const areSeveral = runs.length > 1 || runs.some((run) => /[,;&]\s*[NSEW]|(?<![A-Z])AND(?![A-Z])/.test(run));
  const last = words.at(-1);
  const corner = !areSeveral && !hasLots && section !== null && last && new RegExp('^' + CORNER + '$').test(last)
    ? last.replace(/^NORTH ?/, 'N').replace(/^SOUTH ?/, 'S').slice(0, 2) : null;
  return { ...place, section, quarter: corner, part: hasLots || words.length > (corner ? 1 : 0) };
}

// 'Goldfield, Nevada' -> { name: 'Goldfield', state: 'NV' }; null where the text does not end with a state.
function stateAtEnd(text) {
  const m = new RegExp('^(.*[A-Z0-9)])[\\s,]+(' + STATES + '|' + Object.keys(STATE_NAMES).join('|') + ')\\.?$', 'is').exec(String(text ?? '').trim());
  return m && m[1].trim().length > 2 ? { name: m[1].trim(), state: STATE_NAMES[m[2].toUpperCase()] ?? m[2].toUpperCase() } : null;
}

// A point in the middle of a quarter of a section, or null where the section has no such quarters.
function middleOf(outline, quarter) {
  const ring = quarter && outline ? quartersOf(outline)?.[quarter].coordinates[0] : null;
  return ring ? { lon: (ring[0][0] + ring[2][0]) / 2, lat: (ring[0][1] + ring[2][1]) / 2 } : null;
}

// Null where the text names no township. `lon` and `lat`: the middle of the map.
async function findPlaces(db, text, lon, lat) {
  const asked = parsePlace(text);
  if (!asked) return null;
  const { rows } = await db.query(
    `SELECT t.plss_id AS plss, t.state, ${townshipName('t.label')} AS township, s.section_id AS section, s.label AS "sectionLabel",
            ST_XMin(g.geom) AS west, ST_YMin(g.geom) AS south, ST_XMax(g.geom) AS east, ST_YMax(g.geom) AS north,
            ST_X(ST_PointOnSurface(g.geom)) AS lon, ST_Y(ST_PointOnSurface(g.geom)) AS lat,
            CASE WHEN $7 THEN ST_AsGeoJSON(ST_Multi(s.geom), 9)::json END AS outline
       FROM land.township t
       LEFT JOIN LATERAL (SELECT section_id, label, geom FROM land.section WHERE plss_id = t.plss_id AND ltrim(upper(label), '0') = $2 ORDER BY ST_Area(geom) DESC LIMIT 1) s ON true
       CROSS JOIN LATERAL (SELECT coalesce(s.geom, t.geom) AS geom) g
      WHERE regexp_replace(upper(t.label), '^T?0*([0-9.]+A?)([NS])[ -]*R?0*([0-9.]+A?)([EW])( ?[A-Z]{1,2})?$', '\\1\\2\\3\\4') = $1 AND ($3::text IS NULL OR t.state = $3) AND ($6::text IS NULL OR substr(t.plss_id, 3, 2) = $6)
      ORDER BY ST_Distance(t.geom, ST_SetSRID(ST_MakePoint($4::float8, $5::float8), 4326)), t.plss_id LIMIT 20`,
    [asked.township, asked.section, asked.state, lon, lat, asked.meridian, asked.quarter !== null]
  );
  return { section: asked.section, quarter: asked.quarter, part: asked.part, places: rows.map(({ outline, ...r }) => {
    const middle = middleOf(outline, asked.quarter);
    return { ...r, ...middle, quarter: middle ? asked.quarter : null, meridian: MERIDIANS[r.plss.slice(2, 4)] ?? null };
  }) };
}

module.exports = { parsePlace, findPlaces, stateAtEnd };
