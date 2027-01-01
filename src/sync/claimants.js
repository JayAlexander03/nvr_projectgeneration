// Copies claimant names from a claim listing service into claims.claimant and
// claims.claim_holder, and the sections each claim is listed in, with the
// listing's point for each, into claims.claim_section.
//
// A listing has one row per claim, claimant and piece of a section, so a claim
// is many rows. Holders and sections are never deleted: one that drops out of
// the listing is marked as no longer current.
//
// Two BLM state offices publish claimants too (BLM_LAYERS). Theirs only name
// active claims that no listing names, and give no section and no payment date.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting, today } = require('./run');

const SOURCES = [
  'claims_nv', 'claims_az', 'claims_ca', 'claims_co', 'claims_id',
  'claims_mt', 'claims_nm', 'claims_or_wa', 'claims_ut', 'claims_wy',
];
// Nine sources are service addresses; the layer id differs in each.
const LAYER_NAME = /Mining Claims Listings Points$/i;
const HAS_LAYER_ID = /\/\d+$/;
const FIELDS = [
  'Serial_Number', 'Claimant', 'Customer_Id', 'LocDate', 'Next_Pmt_Due_Date',
  'County', 'MTRS', 'Subdivision',
];
const SERIAL = /^[A-Z0-9]+$/;

// The layers of BLM's own offices, with each field under the name the listings give it.
const BLM_LAYERS = {
  blm_names_ak: { Serial_Number: 'CSE_NR', Claimant: 'CUST_NM', LocDate: 'Location_Date' },
  blm_names_nm: { Serial_Number: 'CLAIM_SER_NUM', Claimant: 'CLAIMANT_NAME' },
};
// Share of listed rows that may disappear while the layer is being read.
const MAX_VANISHED_SHARE = 0.005;

const LEGAL_SUFFIX = new Set([
  'LLC', 'LC', 'INC', 'INCORPORATED', 'CORP', 'CORPORATION', 'CO', 'COMPANY',
  'LTD', 'LIMITED', 'LP', 'LLP', 'LLLP', 'PLC', 'PLLC', 'ULC',
]);

const clean = (value) => {
  const text = String(value ?? '').replaceAll('\u0000', '').trim();
  return text === '' ? null : text;
};
const count = (n) => Number(n).toLocaleString('en-US');

// Suffixes some names spell letter by letter: 'MAMMOTH PACIFIC L P'.
const SPELLED_SUFFIX = [['L', 'L', 'C'], ['L', 'L', 'P'], ['L', 'P']];

// 'D.T. Mining Co., LLC' -> 'DT MINING', so spellings of one company match.
// 'W W CLYDE & CO' -> 'W W CLYDE': the AND goes only with the suffix it joined.
function normalizeName(name) {
  const words = String(name ?? '')
    .toUpperCase()
    .replace(/[.'’]/g, '')
    .replace(/&/g, ' AND ')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
  for (;;) {
    const spelled = SPELLED_SUFFIX.find(
      (letters) => words.length > letters.length && letters.every((l, i) => words[words.length - letters.length + i] === l)
    );
    if (spelled) words.splice(words.length - spelled.length, spelled.length, spelled.join(''));
    if (words.length > 1 && LEGAL_SUFFIX.has(words[words.length - 1])) {
      words.pop();
      if (words.length > 1 && words[words.length - 1] === 'AND') words.pop();
    } else if (!spelled) break;
  }
  return words.join(' ');
}

// '2340067.0' -> '2340067'. Ids are text: some look like 'B20010025_001'.
function cleanCustomerId(value) {
  const id = clean(value);
  return id === null ? null : id.replace(/\.0$/, '');
}

const isoDate = (year, month, day) => {
  const date = new Date(Date.UTC(year, month - 1, day));
  const valid = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return valid && year >= 1000 && year <= 9999 ? date.toISOString().slice(0, 10) : null;
};

// '9/1/2027' (Nevada) or '2027-09-01' (the others) -> '2027-09-01'.
function parseDateText(value) {
  const text = clean(value);
  if (text === null) return null;
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (m) return isoDate(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (m) return isoDate(Number(m[3]), Number(m[1]), Number(m[2]));
  return null;
}

// Milliseconds since 1970, UTC -> '1996-05-10'.
function dateFromMs(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return null;
  return isoDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

const QUARTERS = ['NE', 'NW', 'SW', 'SE'];
const HALVES = { N: ['NE', 'NW'], S: ['SW', 'SE'], E: ['NE', 'SE'], W: ['NW', 'SW'] };

// A quarter ('NE', 'NE4', 'NE1/4') or a half ('N', 'N2', 'N1/2'), quarters first.
const ALIQUOT_PART = /[NS][EW](?:1\/4|4)?|[NSEW](?:1\/2|2)?/g;
const ALIQUOT = /^(?:[NS][EW](?:1\/4|4)?|[NSEW](?:1\/2|2)?)+$/;

// The quarters named by one aliquot description, written smallest part first:
// its last part decides. 'SWNE' -> NE, 'W2SW4NW4' -> NW, 'N2N2' -> NE and NW.
// Null when the text is not one: 'LOT', '4', or a word ending in a bare letter.
function quartersOfAliquot(token) {
  if (!ALIQUOT.test(token)) return null;
  const last = token.match(ALIQUOT_PART).pop();
  if (/^[NS][EW]/.test(last)) return [last.slice(0, 2)];
  return last.length > 1 ? HALVES[last[0]] : null;
}

// The quarter sections a subdivision names: 'NW' -> NW, 'SWNE' (the south-west
// quarter of the north-east quarter) -> NE, 'NW,SW' and 'SE SW' -> two quarters,
// 'Government Lot 3' -> none. Parts with sizes separated by spaces are one
// description, not a list: 'S2 NW4 NE4' -> NE. A list in words is read too:
// 'SE1/4 of NW1/4 and the NE 1/4 of SW 1/4' -> NW and SW.
function quartersOf(subdivision) {
  const found = new Set(aliquotsOf(subdivision).pieces.map((tokens) => quartersOfAliquot(tokens.at(-1))).flat());
  return QUARTERS.filter((q) => found.has(q));
}

// The same, down to the quarter-quarters where the text names them: 'SWNE' -> SWNE, 'W2NE' -> NWNE and SWNE,
// 'NE' -> NE. Anything finer keeps its quarter-quarter: 'E2SWSE' -> SWSE. Beside a lot or a piece that cannot
// be read, only the quarters are given.
function quarterQuartersOf(subdivision) {
  const { pieces, isWhole } = aliquotsOf(subdivision);
  if (!isWhole) return quartersOf(subdivision);
  const found = new Set();
  for (const tokens of pieces) {
    const parts = tokens.join('').match(ALIQUOT_PART).map((part) => part.replace(/1\/[24]|[24]/, ''));
    // More than four quarters of quarters is under 2.5 acres: two pieces run together, of which only the last quarter is sure.
    const isRunTogether = parts.filter((part) => part.length === 2).length > 4;
    const [inner, last] = [isRunTogether ? undefined : parts.at(-2), parts.at(-1)];
    for (const quarter of HALVES[last] ?? [last]) {
      if (inner === undefined) found.add(quarter);
      // 'S2N2' is the south half of both quarters; 'E2N2' is told by its quarters only.
      else if (last.length === 1 && !(inner.length === 1 && 'NS'.includes(inner) === 'NS'.includes(last))) found.add(quarter);
      else (HALVES[inner] ?? [inner]).forEach((q) => found.add(q + quarter));
    }
  }
  return [...found].filter((piece) => piece.length === 2 || !found.has(piece.slice(2))).sort();
}

// The pieces a subdivision lists, each as its aliquot words, and whether all of it was read as such.
function aliquotsOf(subdivision) {
  const pieces = [];
  let isWhole = true;
  for (const item of plainAliquots(subdivision).split(/[,;&]|\b(?:AND|OR)\b/).flatMap(listedByGaps)) {
    const tokens = item.split(/\s+/).filter((token) => quartersOfAliquot(token) !== null);
    if (/\bL(?:OTS?)?[\s-]*\d/.test(item) || (tokens.length === 0 && /[A-Z0-9]/.test(item))) isWhole = false;
    if (tokens.length === 0) continue;
    // 'N1/2 of Lot 9' halves the lot, whose place in the section is not known.
    if (isHalf(tokens.at(-1)) && /\bL(?:OTS?)?[\s-]*\d/.test(item)) continue;
    const isOneDescription = tokens.some((token) => /\d/.test(token));
    pieces.push(...(isOneDescription ? [tokens] : tokens.map((token) => [token])));
  }
  return { pieces, isWhole };
}

// 'the East ½ of the NE 1/4' -> 'THE E1/2 NE1/4'.
const plainAliquots = (text) => String(text ?? '').toUpperCase()
  .replace(/¼/g, '1/4').replace(/½/g, '1/2')
  .replace(/\b([NS])(?:ORTH|OUTH)([EW])(?:AST|EST)\s+QUARTER\b/g, (_, ns, ew) => ns + ew + '1/4')
  .replace(/\b([NSEW])(?:ORTH|OUTH|AST|EST)\s+(?:HALF|1\/2)(?!\d)/g, '$11/2')
  .replace(/\b([NS][EW]|[NSEW])\s+(1\/[24])(?!\d)/g, '$1$2')
  .replace(/\s+OF\s+(?:THE\s+)?/g, ' ')
  .replace(/[()]|\.(?=[\s,]|$)/g, '')
  // 'S 1/2, NW 1/4, SE 1/4' is one piece: a claim is never half a section.
  .replace(/\b[NSEW]1\/2(?:,\s*[NS][EW]1\/4)+/g, (one) => one.replace(/,/g, ' '));

const partsOf = (text) => text.split(/\s+/).filter((t) => quartersOfAliquot(t) !== null).flatMap((t) => t.match(ALIQUOT_PART));
const isHalf = (token) => !/^[NS][EW]/.test(token.match(ALIQUOT_PART).pop());

// Pieces set apart only by wider gaps: 'NE4 SE4 SW4   W2 NE4 NW4 SE4'. Only where each
// piece is a whole description, so 'E1/2  NWSW' stays one.
function listedByGaps(item) {
  const pieces = item.trim().split(/\s{2,}/);
  return pieces.length > 1 && pieces.every((piece) => {
    const parts = partsOf(piece);
    return parts.length > 1 && !isHalf(parts.at(-1));
  }) ? pieces : [item];
}

// [longitude, latitude] of a listing point, or two nulls when it has none.
function pointOf(geometry) {
  const [lon, lat] = (geometry && geometry.type === 'Point' && geometry.coordinates) || [];
  const usable = Number.isFinite(lon) && Number.isFinite(lat) && Math.abs(lon) <= 180 && Math.abs(lat) <= 90 &&
    !(lon === 0 && lat === 0);
  return usable ? [lon, lat] : [null, null];
}

// One listing row, cleaned. `date` is the day of the sync: later location dates are refused.
function toRow({ properties: p, geometry }, { maskText, date }) {
  const [lon, lat] = pointOf(geometry);
  const name = clean(p.Claimant);
  const isMasked = name === maskText;
  const located = dateFromMs(p.LocDate);
  const isFuture = located !== null && located > date;
  const paymentText = clean(p.Next_Pmt_Due_Date);
  const payment = parseDateText(paymentText);
  return {
    serial_number: clean(p.Serial_Number),
    name_raw: name,
    name_norm: name === null ? null : (isMasked ? name : normalizeName(name) || name.toUpperCase()),
    customer_id: isMasked ? null : cleanCustomerId(p.Customer_Id),
    is_masked: isMasked,
    location_date: isFuture ? null : located,
    next_payment_due: payment,
    county: clean(p.County),
    mtrs: clean(p.MTRS),
    subdivision: clean(p.Subdivision) ?? '',
    quarters: quartersOf(p.Subdivision),
    lon,
    lat,
    futureDate: isFuture,
    badPayment: paymentText !== null && payment === null,
  };
}

// A person written after the company: 'AMM LLC DUNN RANDY A' -> 'AMM LLC'. One word is part of the name: 'GOLD INC DOLPHIN'.
const SUFFIXES = [...LEGAL_SUFFIX].join('|');
const CONTACT = new RegExp('^(.*\\S\\s(?:' + SUFFIXES + ')\\.?),?\\s+(?!(?:OF|AND)\\b|&)[^\\s()]+\\s+[^()]+$', 'i');
// 'HERNANDEZ MANUEL ET AL' -> 'HERNANDEZ MANUEL'; 'COEUR ALASKA INC ATTN LAND DEPARTMENT' -> 'COEUR ALASKA INC'.
const plainName = (value) => clean(String(clean(value) ?? '').replace(/\s+/g, ' ')
  .replace(/\s+(?:ATTN\b|C\/O\b|P\.? ?O\.? BOX\b).*$/i, '')
  .replace(/[\s,]+(?:ET ?AL|ETC)\.?$/i, '').replace(/\s+THE$/i, '')
  .replace(CONTACT, (whole, company) => (new RegExp('\\b(?:' + SUFFIXES + ')\\b', 'i').test(whole.slice(company.length)) ? whole : company)));

// Words that only the name of an organisation has.
const ORGANISATION = new RegExp('\\b(?:' + [
  ...LEGAL_SUFFIX, 'FLP', 'TRUST', 'PARTNERSHIP', 'PARTNERS', 'JV', 'VENTURES?', 'MINES', 'MINING', 'MINERALS?', 'METALS?', 'GOLDMINES?',
  'PLACERS', 'RESOURCES?', 'EXPLORATIONS?', 'DEVELOPMENTS?', 'ENTERPRISES?', 'HOLDINGS?', 'INDUSTRIES', 'SERVICES', 'PROPERTIES', 'PROJECTS?',
  'ASSOCIATION', 'ASSOCIATES', 'SOCIETY', 'CLUB', 'UNIVERSITY', 'PROSPECTORS', 'CARBONATES', 'GEOMATICS', 'URANIUM', 'LITHIUM', 'RARE EARTHS?',
].join('|') + ')\\b', 'i');

// BLM shows the names of people only to those who sign in, and the listings mask them, but these layers do not.
// So a name is kept when it is plainly an organisation's, or when a listing or BLM's records of March 2025 give it, which
// mask people too; any other becomes Private Individuals.
function asListing(feature, fields, { known, maskText }) {
  const p = feature.properties;
  const row = Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, p[field]]));
  const name = plainName(row.Claimant);
  const isShown = name === null || ORGANISATION.test(name.replace(/\./g, '')) || known.has(normalizeName(name));
  // The first day of 1900 stands for no date.
  const located = dateFromMs(row.LocDate) === '1900-01-01' ? null : row.LocDate;
  return { properties: { ...row, Claimant: isShown ? name : maskText, LocDate: located }, geometry: null };
}

// Leaves in the stage only what BLM's own layer adds: active claims that no listing names.
// Returns how many claims the layer holds and how many of them have a claimant.
async function keepUnlisted(db, sourceCode) {
  const held = (
    await db.query(
      `SELECT count(DISTINCT serial_number)::int AS claims,
              count(DISTINCT serial_number) FILTER (WHERE name_raw IS NOT NULL)::int AS named FROM listing_stage`
    )
  ).rows[0];
  await db.query(
    `DELETE FROM listing_stage s
      WHERE NOT EXISTS (SELECT 1 FROM claims.claim c WHERE c.serial_number = s.serial_number AND c.is_open)
         OR EXISTS (SELECT 1 FROM claims.claim_holder h
                     WHERE h.serial_number = s.serial_number AND h.basis = 'source' AND h.is_current AND h.source_code <> $1)`,
    [sourceCode]
  );
  return held;
}

async function createStage(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.listing_stage, pg_temp.listing_claim, pg_temp.listing_holder, pg_temp.listing_section');
  await db.query(
    `CREATE TEMP TABLE listing_stage (
       serial_number text NOT NULL, name_raw text, name_norm text, customer_id text, is_masked boolean NOT NULL,
       location_date date, next_payment_due date, county text, mtrs text, subdivision text NOT NULL,
       quarters text[] NOT NULL, lon float8, lat float8)`
  );
}

async function stageRows(db, rows) {
  if (rows.length === 0) return;
  await db.query(
    `INSERT INTO listing_stage
     SELECT serial_number, name_raw, name_norm, customer_id, is_masked, location_date, next_payment_due,
            county, mtrs, subdivision, quarters, lon, lat
       FROM jsonb_to_recordset($1::jsonb) AS t (
              serial_number text, name_raw text, name_norm text, customer_id text, is_masked boolean,
              location_date date, next_payment_due date, county text, mtrs text, subdivision text,
              quarters text[], lon float8, lat float8)`,
    [JSON.stringify(rows)]
  );
}

// One row per claim, and one per place it is listed in. Rows of one claim in
// one place carry the same point; were they to differ, the lowest is taken.
// The dates are the same on every row of a claim; the
// county is not, so the one on most rows is taken, the first by name on a tie.
async function summarizeStage(db) {
  await db.query(
    `CREATE TEMP TABLE listing_claim AS
     SELECT s.serial_number, s.location_date, s.next_payment_due, c.county
       FROM (SELECT serial_number, min(location_date) AS location_date,
                    max(next_payment_due) AS next_payment_due
               FROM listing_stage GROUP BY serial_number) s
       LEFT JOIN (SELECT DISTINCT ON (serial_number) serial_number, county
                    FROM (SELECT serial_number, county, count(*) AS n
                            FROM listing_stage WHERE county IS NOT NULL GROUP BY 1, 2) by_county
                   ORDER BY serial_number, n DESC, county) c USING (serial_number)`
  );
  await db.query('CREATE UNIQUE INDEX ON listing_claim (serial_number)');
  await db.query(
    `CREATE TEMP TABLE listing_section AS
     SELECT serial_number, mtrs, subdivision, quarters,
            ST_SetSRID(ST_MakePoint(p[1], p[2]), 4326)::geometry(Point, 4326) AS geom
       FROM (SELECT serial_number, mtrs, subdivision, min(quarters) AS quarters,
                    min(ARRAY[lon, lat]) FILTER (WHERE lon IS NOT NULL) AS p
               FROM listing_stage WHERE mtrs IS NOT NULL GROUP BY 1, 2, 3) placed`
  );
  await db.query('CREATE INDEX ON listing_section (serial_number)');
  await db.query('ANALYZE listing_claim');
  await db.query('ANALYZE listing_section');
}

async function mergeClaimants(db) {
  const added = await db.query(
    `INSERT INTO claims.claimant (name_raw, name_norm, customer_id, is_masked)
     SELECT DISTINCT ON (name_raw, customer_id) name_raw, name_norm, customer_id, is_masked
       FROM listing_stage WHERE name_raw IS NOT NULL
      ORDER BY name_raw, customer_id
     ON CONFLICT DO NOTHING`
  );
  // Claimants stored earlier get the name as it is normalised today.
  await db.query(
    `UPDATE claims.claimant c SET name_norm = s.name_norm
       FROM (SELECT DISTINCT name_raw, customer_id, name_norm FROM listing_stage
              WHERE name_raw IS NOT NULL AND NOT is_masked) s
      WHERE c.name_raw = s.name_raw AND c.customer_id IS NOT DISTINCT FROM s.customer_id
        AND NOT c.is_masked AND c.name_norm <> s.name_norm`
  );
  // Every masked row belongs to the one masked claimant, whatever its spelling.
  await db.query(
    `CREATE TEMP TABLE listing_holder AS
     SELECT s.serial_number, c.id AS claimant_id
       FROM (SELECT DISTINCT serial_number, name_raw, customer_id FROM listing_stage
              WHERE name_raw IS NOT NULL AND NOT is_masked) s
       JOIN claims.claimant c
         ON c.name_raw = s.name_raw AND c.customer_id IS NOT DISTINCT FROM s.customer_id AND NOT c.is_masked
     UNION
     SELECT s.serial_number, c.id
       FROM (SELECT DISTINCT serial_number FROM listing_stage WHERE is_masked) s
       JOIN claims.claimant c ON c.is_masked`
  );
  await db.query('CREATE INDEX ON listing_holder (serial_number)');
  await db.query('ANALYZE listing_holder');
  return added.rowCount;
}

// A holder already stored under another source is left to that source while
// it is current there, so two services can never undo each other's work. Only
// what came from BLM's own layers a listing takes over: they give no payment date.
// A date or county the listing stops giving keeps its stored value.
// `endMissing` is false when the listing was not read in full: a holder that
// was not seen may be on a row that could not be read.
async function mergeHolders(db, sourceCode, date, { endMissing }) {
  const counts = (
    await db.query(
      `SELECT count(*)::int AS listed,
              count(*) FILTER (WHERE h.serial_number IS NULL)::int AS new,
              count(*) FILTER (WHERE NOT h.is_current)::int AS returned,
              count(*) FILTER (WHERE h.is_current AND h.source_code = $1
                AND (h.location_date, h.next_payment_due, h.county)
                    IS DISTINCT FROM (coalesce(c.location_date, h.location_date),
                                      coalesce(c.next_payment_due, h.next_payment_due),
                                      coalesce(c.county, h.county)))::int AS changed
         FROM listing_holder l
         JOIN listing_claim c USING (serial_number)
         LEFT JOIN claims.claim_holder h
           ON h.serial_number = l.serial_number AND h.claimant_id = l.claimant_id AND h.basis = 'source'`,
      [sourceCode]
    )
  ).rows[0];
  await db.query(
    `INSERT INTO claims.claim_holder AS h (serial_number, claimant_id, basis, source_code, location_date,
            next_payment_due, county, first_seen, last_seen, is_current)
     SELECT l.serial_number, l.claimant_id, 'source', $1, c.location_date, c.next_payment_due, c.county,
            $2, $2, true
       FROM listing_holder l JOIN listing_claim c USING (serial_number)
     ON CONFLICT (serial_number, claimant_id, basis) DO UPDATE
        SET source_code = EXCLUDED.source_code,
            location_date = coalesce(EXCLUDED.location_date, h.location_date),
            next_payment_due = coalesce(EXCLUDED.next_payment_due, h.next_payment_due),
            county = coalesce(EXCLUDED.county, h.county),
            last_seen = EXCLUDED.last_seen, is_current = true
      WHERE (NOT h.is_current OR h.source_code IS NOT DISTINCT FROM EXCLUDED.source_code OR h.source_code = ANY ($3))
        AND (h.is_current, h.source_code, h.location_date, h.next_payment_due, h.county, h.last_seen)
            IS DISTINCT FROM
            (true, EXCLUDED.source_code, coalesce(EXCLUDED.location_date, h.location_date),
             coalesce(EXCLUDED.next_payment_due, h.next_payment_due), coalesce(EXCLUDED.county, h.county),
             EXCLUDED.last_seen)`,
    [sourceCode, date, Object.keys(BLM_LAYERS)]
  );
  const ended = endMissing
    ? await db.query(
      `UPDATE claims.claim_holder h SET is_current = false
        WHERE h.source_code = $1 AND h.basis = 'source' AND h.is_current
          AND NOT EXISTS (SELECT 1 FROM listing_holder l
                           WHERE l.serial_number = h.serial_number AND l.claimant_id = h.claimant_id)`,
      [sourceCode]
    )
    : { rowCount: 0 };
  // A listing now names the holder, so a guess made for that claim is over.
  const confirmed = await db.query(
    `UPDATE claims.claim_holder h SET is_current = false
      WHERE h.basis = 'inferred' AND h.is_current
        AND EXISTS (SELECT 1 FROM listing_holder l WHERE l.serial_number = h.serial_number)`
  );
  return { ...counts, ended: ended.rowCount, confirmed: confirmed.rowCount };
}

// A point the listing stops giving keeps its stored value.
async function mergeSections(db, sourceCode, date, { endMissing }) {
  const counts = (
    await db.query(
      `SELECT count(*)::int AS listed, count(*) FILTER (WHERE c.serial_number IS NULL)::int AS new,
              count(*) FILTER (WHERE c.serial_number IS NOT NULL AND l.geom IS NOT NULL
                AND ST_AsBinary(c.geom) IS DISTINCT FROM ST_AsBinary(l.geom))::int AS moved
         FROM listing_section l
         LEFT JOIN claims.claim_section c USING (serial_number, mtrs, subdivision)`
    )
  ).rows[0];
  await db.query(
    `INSERT INTO claims.claim_section AS c (serial_number, mtrs, subdivision, quarters, source_code,
            first_seen, last_seen, is_current, geom)
     SELECT serial_number, mtrs, subdivision, quarters, $1, $2, $2, true, geom FROM listing_section
     ON CONFLICT (serial_number, mtrs, subdivision) DO UPDATE
        SET quarters = EXCLUDED.quarters, source_code = EXCLUDED.source_code,
            last_seen = EXCLUDED.last_seen, is_current = true, geom = coalesce(EXCLUDED.geom, c.geom)
      WHERE (NOT c.is_current OR c.source_code = EXCLUDED.source_code)
        AND (c.is_current, c.source_code, c.quarters, c.last_seen, ST_AsBinary(c.geom))
            IS DISTINCT FROM
            (true, EXCLUDED.source_code, EXCLUDED.quarters, EXCLUDED.last_seen,
             ST_AsBinary(coalesce(EXCLUDED.geom, c.geom)))`,
    [sourceCode, date]
  );
  const ended = endMissing
    ? await db.query(
      `UPDATE claims.claim_section c SET is_current = false
        WHERE c.source_code = $1 AND c.is_current
          AND NOT EXISTS (SELECT 1 FROM listing_section l
                           WHERE l.serial_number = c.serial_number AND l.mtrs = c.mtrs
                             AND l.subdivision = c.subdivision)`,
      [sourceCode]
    )
    : { rowCount: 0 };
  return { ...counts, ended: ended.rowCount };
}

// A sync of one listing service: syncClaimants('claims_nv')(db, arcgis, options).
function syncClaimants(sourceCode) {
  const layer = BLM_LAYERS[sourceCode];
  if (!layer && !SOURCES.includes(sourceCode)) throw new Error(sourceCode + ' is not a claim listing source');
  return (db, arcgis, { date = today(), onProgress = () => {} } = {}) =>
    recordSync(db, sourceCode, async (source, runId, { finish, progress }) => {
      const maskText = await getSetting(db, 'masked_claimant_text');
      const maxDropPercent = Number(await getSetting(db, 'sync_drop_stop_percent'));
      const lastGood = (
        await db.query(
          `SELECT rows_read FROM meta.sync_run
            WHERE source_code = $1 AND status IN ('ok', 'warning') AND rows_read IS NOT NULL
            ORDER BY id DESC LIMIT 1`,
          [sourceCode]
        )
      ).rows[0];
      const claimsBefore = (
        await db.query(
          `SELECT count(DISTINCT serial_number)::int AS n FROM claims.claim_holder
            WHERE source_code = $1 AND is_current`,
          [sourceCode]
        )
      ).rows[0].n;
      const holdersBefore = (
        await db.query(
          `SELECT count(*)::int AS n FROM claims.claim_holder
            WHERE source_code = $1 AND basis = 'source' AND is_current`,
          [sourceCode]
        )
      ).rows[0].n;
      const stopIfTooFew = (now, before, what) => {
        if (now === 0) throw new Error('stopped: the source returned no ' + what + '. Nothing was changed.');
        if (now < before * (1 - maxDropPercent / 100)) {
          throw new Error(
            'stopped: the source has ' + now + ' ' + what + ', more than ' + maxDropPercent +
            '% fewer than the ' + before + ' at the last good sync. Nothing was changed.'
          );
        }
      };

      const known = layer && new Set(
        (await db.query('SELECT name_norm FROM claims.claimant WHERE customer_id IS NOT NULL AND NOT is_masked UNION SELECT name_norm FROM claims.past_party')).rows.map((r) => r.name_norm)
      );
      const url = HAS_LAYER_ID.test(source.url) ? source.url : await arcgis.findLayer(source.url, LAYER_NAME);
      await createStage(db);
      let staged = 0;
      let listed = 0;
      let usable = 0;
      let futureDates = 0;
      let badPayments = 0;
      const { expected, read, vanished } = await arcgis.readLayer(url, {
        fields: layer ? Object.values(layer) : FIELDS,
        returnGeometry: !layer, // points only, so pages stay small
        onStart: async (total) => {
          stopIfTooFew(total, lastGood ? lastGood.rows_read : 0, 'rows');
          listed = total;
          onProgress(0, total);
          await progress(0, total);
        },
        onPage: async (features) => {
          const rows = features
            .map((f) => toRow(layer ? asListing(f, layer, { known, maskText }) : f, { maskText, date }))
            .filter((r) => r.serial_number && SERIAL.test(r.serial_number));
          for (const r of rows) {
            if (r.futureDate) futureDates += 1;
            if (r.badPayment) badPayments += 1;
          }
          await stageRows(db, rows);
          usable += rows.length;
          staged += features.length;
          onProgress(staged, listed);
          await progress(staged, listed);
        },
      });
      if (vanished.length > expected * MAX_VANISHED_SHARE) {
        throw new Error(
          'stopped: ' + vanished.length + ' of ' + expected +
          ' listed rows could not be read. The source may be updating. Nothing was changed.'
        );
      }
      stopIfTooFew(usable, lastGood ? lastGood.rows_read : 0, 'usable rows');
      await db.query('CREATE INDEX ON listing_stage (serial_number)');
      await db.query('ANALYZE listing_stage');
      let held = null;
      if (layer) {
        held = await keepUnlisted(db, sourceCode);
        // A claimant column that came back empty, in whole or in part, must not end the holders.
        if (held.named < held.claims * (1 - maxDropPercent / 100)) {
          throw new Error('stopped: only ' + held.named + ' of ' + held.claims + ' claims have a claimant. Nothing was changed.');
        }
      }
      await summarizeStage(db);
      const claims = (await db.query('SELECT count(*)::int AS n FROM listing_claim')).rows[0].n;
      // What BLM's own layers add shrinks as the listings catch up.
      if (!layer) stopIfTooFew(claims, claimsBefore, 'claims');

      // Rows that could not be read may hold holders and sections that are
      // still listed, so a run with any of them ends nothing.
      const endMissing = vanished.length === 0;
      const warnings = [];
      if (!endMissing) {
        warnings.push(
          vanished.length + ' of ' + expected + ' rows changed at the source during the read, ' +
          'so no holder or section was ended in this run.'
        );
      }
      if (read > usable) warnings.push((read - usable) + ' rows had no usable serial number and were skipped.');

      const result = await inTransaction(db, async () => {
        const newClaimants = await mergeClaimants(db);
        // A listing whose claimant column came back empty must not end every holder.
        const holdersListed = (await db.query('SELECT count(*)::int AS n FROM listing_holder')).rows[0].n;
        if (!layer) stopIfTooFew(holdersListed, holdersBefore, 'holders');
        const holders = await mergeHolders(db, sourceCode, date, { endMissing });
        const sections = await mergeSections(db, sourceCode, date, { endMissing });
        const gaps = (
          await db.query(
            `SELECT count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM listing_holder h
                                      WHERE h.serial_number = c.serial_number))::int AS no_claimant,
                    count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM listing_section s
                                      WHERE s.serial_number = c.serial_number))::int AS no_section,
                    count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM listing_section s
                                      WHERE s.serial_number = c.serial_number AND s.geom IS NOT NULL))::int AS no_point,
                    count(*) FILTER (WHERE c.location_date IS NULL)::int AS no_date
               FROM listing_claim c`
          )
        ).rows[0];
        const notes = layer ? [
          count(held.claims) + ' claims, of which ' + count(claims) + ' are active and named by no listing. They have ' + count(holders.listed) + ' holders.',
        ] : [
          count(claims) + ' claims, ' + count(holders.listed) + ' holders, ' +
          count(sections.listed) + ' section rows.',
        ];
        if (newClaimants > 0) notes.push(count(newClaimants) + ' new claimants.');
        if (holders.returned > 0) notes.push(count(holders.returned) + ' holders returned to the listing.');
        if (holders.confirmed > 0) notes.push(count(holders.confirmed) + ' inferred owners replaced by the listed holder.');
        if (sections.new > 0 || sections.ended > 0) {
          notes.push(count(sections.new) + ' section rows added, ' + count(sections.ended) + ' ended.');
        }
        if (gaps.no_claimant > 0) notes.push(count(gaps.no_claimant) + ' claims list no claimant.');
        if (!layer && gaps.no_section > 0) notes.push(count(gaps.no_section) + ' claims list no section.');
        if (!layer && gaps.no_point > 0) notes.push(count(gaps.no_point) + ' claims have no point.');
        if (sections.moved > 0) notes.push(count(sections.moved) + ' section rows changed their point.');
        if (gaps.no_date > 0) notes.push(count(gaps.no_date) + ' claims have no location date.');
        if (futureDates > 0) notes.push(count(futureDates) + ' rows had a location date in the future, which was not stored.');
        if (badPayments > 0) notes.push(count(badPayments) + ' rows had an unreadable payment date.');
        const merged = {
          read,
          new: holders.new,
          changed: holders.changed + holders.returned,
          closed: holders.ended,
          noShape: null,
          claims,
          newClaimants,
          sections,
          message: notes.join(' '),
          warnings,
        };
        await finish(merged);
        return merged;
      });
      // Housekeeping only: the sync is already saved.
      await db.query('DROP TABLE IF EXISTS listing_stage, listing_claim, listing_holder, listing_section').catch(() => {});
      await db.query('ANALYZE claims.claimant').catch(() => {});
      await db.query('ANALYZE claims.claim_holder').catch(() => {});
      await db.query('ANALYZE claims.claim_section').catch(() => {});
      return result;
    });
}

module.exports = { syncClaimants, SOURCES, BLM_LAYERS, normalizeName, cleanCustomerId, parseDateText, quartersOf, quarterQuartersOf };
