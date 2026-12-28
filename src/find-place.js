// Finding a township or a section by its name, as the app and the geologist write it: 'T33N R53E', '33N 53E sec 21',
// 'Section 21, T33N R53E, NV'. The same name lies in several states and meridians, so all of them are told, nearest first.
'use strict';

const { townshipName } = require('./tiles');

const STATES = 'AZ|CA|CO|ID|MT|NM|NV|OR|UT|WA|WY';
const NUMBER = '0*(\\d*\\.?\\d+A?)';
const TOWNSHIP = new RegExp('(?:^|[^A-Z0-9.])(?:TOWNSHIP|TWP|T)?\\s*\\.?\\s*' + NUMBER + '\\s*(N|S)(?:ORTH|OUTH)?[\\s,;.-]*(?:RANGE|RGE|RNG|R)?\\s*\\.?\\s*' + NUMBER + '\\s*(E|W)(?:AST|EST)?(?: ?(?:[NS]|AE|[AB]))?(?![A-Z0-9])');
const STATE_NAMES = { ARIZONA: 'AZ', CALIFORNIA: 'CA', COLORADO: 'CO', IDAHO: 'ID', MONTANA: 'MT', 'NEW MEXICO': 'NM', NEVADA: 'NV', OREGON: 'OR', UTAH: 'UT', WASHINGTON: 'WA', WYOMING: 'WY' };
const STATE = new RegExp('(?:^|[^A-Z0-9])(' + STATES + ')(?![A-Z0-9])');
const SECTION = /^(?:SECTION|SEC|S)?[\s.]*0*(\d{1,2}[A-Z]?)$/;
// The meridians of the 11 states, by BLM's number.
const MERIDIANS = {
  '06': 'Sixth Principal', '08': 'Boise', 14: 'Gila and Salt River', 15: 'Humboldt', 20: 'Montana', 21: 'Mount Diablo', 22: 'Navajo', 23: 'New Mexico',
  26: 'Salt Lake', 27: 'San Bernardino', 30: 'Uintah', 31: 'Ute', 33: 'Willamette', 34: 'Wind River',
};

// How the common ones are written for short.
const SHORT = { 'MDB?&?M': '21', 'SBB?&?M': '27', NMPM: '23', 'G&?SRB?&?M': '14', 'SLB?&?M': '26', 'WM': '33', BM: '08', HM: '15', '(?:6TH|SIXTH) ?PM': '06' };
const MERIDIAN = [...Object.entries(MERIDIANS).map(([code, name]) => [name.toUpperCase() + ' MERIDIAN', code]), ...Object.entries(SHORT)]
  .map(([pattern, code]) => [new RegExp('(?:^|[^A-Z0-9])(?:' + pattern + ')(?![A-Z0-9])'), code]);

// What the text names, or null where it names no township. A text with anything else in it may be the name of a claim.
function parsePlace(text) {
  const said = String(text ?? '').toUpperCase().replace(/\s*(?:\b1\/2|½)/g, '.5');
  const t = TOWNSHIP.exec(said);
  if (!t) return null;
  const tidy = (s) => s.replace(/^[\s,;.:-]+|[\s,;:.-]+$/g, '');
  let rest = tidy(said.slice(0, t.index) + ' ' + said.slice(t.index + t[0].length));
  const [taken, meridian = null] = MERIDIAN.find(([pattern]) => pattern.test(rest)) ?? [];
  if (taken) rest = tidy(rest.replace(taken, ' '));
  for (const [name, code] of Object.entries(STATE_NAMES)) rest = rest.replace(new RegExp('(^|[^A-Z0-9])' + name + '(?![A-Z0-9])'), '$1' + code);
  const state = STATE.exec(rest)?.[1] ?? null;
  if (state) rest = tidy(rest.replace(STATE, ' '));
  rest = tidy(rest.replace(/ OF$/, ''));
  const section = rest === '' ? null : SECTION.exec(rest)?.[1];
  if (section === undefined) return null;
  return { township: t[1] + t[2] + t[3] + t[4], state, meridian, section };
}

// Null where the text names no township. `lon` and `lat`: the middle of the map.
async function findPlaces(db, text, lon, lat) {
  const asked = parsePlace(text);
  if (!asked) return null;
  const { rows } = await db.query(
    `SELECT t.plss_id AS plss, t.state, ${townshipName('t.label')} AS township, s.section_id AS section, s.label AS "sectionLabel",
            ST_XMin(g.geom) AS west, ST_YMin(g.geom) AS south, ST_XMax(g.geom) AS east, ST_YMax(g.geom) AS north,
            ST_X(ST_PointOnSurface(g.geom)) AS lon, ST_Y(ST_PointOnSurface(g.geom)) AS lat
       FROM land.township t
       LEFT JOIN LATERAL (SELECT section_id, label, geom FROM land.section WHERE plss_id = t.plss_id AND ltrim(upper(label), '0') = $2 ORDER BY ST_Area(geom) DESC LIMIT 1) s ON true
       CROSS JOIN LATERAL (SELECT coalesce(s.geom, t.geom) AS geom) g
      WHERE regexp_replace(upper(t.label), '^T?0*([0-9.]+A?)([NS])[ -]*R?0*([0-9.]+A?)([EW])( ?[A-Z]{1,2})?$', '\\1\\2\\3\\4') = $1 AND ($3::text IS NULL OR t.state = $3) AND ($6::text IS NULL OR substr(t.plss_id, 3, 2) = $6)
      ORDER BY ST_Distance(t.geom, ST_SetSRID(ST_MakePoint($4::float8, $5::float8), 4326)), t.plss_id LIMIT 20`,
    [asked.township, asked.section, asked.state, lon, lat, asked.meridian]
  );
  return { section: asked.section, places: rows.map((r) => ({ ...r, meridian: MERIDIANS[r.plss.slice(2, 4)] ?? null })) };
}

module.exports = { parsePlace, findPlaces };
