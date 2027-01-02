// A candidate as a file: GeoJSON, KML, or a zipped Shapefile. Written here by
// hand; all three formats are open and small. Longitude and latitude, WGS 84.
'use strict';

const zlib = require('node:zlib');
const { readFacts, PICKABLE, UNSHOWN_FROM, refuse } = require('./cells');
const { ranked, mean, availOf, stateOf, inDoubt, platCheck, unmappedFor, CLAIMS_ON, HOLDER, HOLDER_NAME } = require('./candidates');
const { unmappedOn } = require('./unmapped');
const { namedOnCandidates } = require('./named-claims');
const { describe, readPlaces, readCounties } = require('./legal');
const { getSetting } = require('./sync/run');
const { CANDIDATE, reading } = require('./ranked');

const NOTICE = 'Likely open, never confirmed. Check the plat, the county records (new claims show late at BLM) and the ground before staking.';
const FORMATS = {
  geojson: { type: 'application/geo+json', make: geojson },
  kml: { type: 'application/vnd.google-earth.kml+xml', make: kml },
  zip: { type: 'application/zip', make: shapefile },
};

const day = (at) => at.getFullYear() + '-' + String(at.getMonth() + 1).padStart(2, '0') + '-' + String(at.getDate()).padStart(2, '0'); // in this PC's time

// The candidate and its cells, with GeoJSON polygons whose outer rings run counterclockwise. Scores and
// conflicts are those of now, as on the page. All decimals are kept: rounding folds the thinnest cells.
async function readForExport(db, id) {
  let c = (
    await db.query(
      `SELECT d.id, d.name, d.status, k.name AS commodity, k.is_metal, k.metals_doubt,
              (SELECT n.holding_note FROM app.mineral n WHERE n.code = k.code) AS holding_note, d.acres::float8 AS acres, ${CANDIDATE('d.id', 'd.commodity_code')}, d.outlined_at,
              ST_AsGeoJSON(ST_ForcePolygonCCW(d.geom), 15)::jsonb AS shape
         FROM app.candidate d JOIN app.commodity k ON k.code = d.commodity_code WHERE d.id = $1`,
      [id]
    )
  ).rows[0];
  if (!c) throw refuse(404, 'There is no such candidate. It may have been deleted.');
  c.cells = (
    await db.query(
      `SELECT q.qq_id AS id, q.section_id AS section, q.label, q.acres::float8 AS acres, q.is_approximate AS approximate,
              ST_AsGeoJSON(ST_ForcePolygonCCW(q.geom), 15)::jsonb AS shape
         FROM app.candidate_cell x JOIN land.quarter_quarter q USING (qq_id) WHERE x.candidate_id = $1 ORDER BY q.qq_id`,
      [id]
    )
  ).rows;
  const land = await readFacts(db, c.cells.map((x) => x.id));
  for (const x of c.cells) {
    x.facts = land.get(x.id);
    const state = stateOf(x.facts, c);
    x.conflict = PICKABLE.has(state) ? null : state;
  }
  c.conflicts = c.cells.filter((x) => x.conflict).length;
  c.availability = 100 * mean(c.cells, (x) => availOf(x.facts, c));
  c = ranked(c, await reading(db), c.availability);
  // Who has claims somewhere in the quarter sections of its cells.
  c.partClaimed = c.cells.filter((x) => stateOf(x.facts, c) === 'part_claimed').length;
  c.claims = (
    await db.query(
      `SELECT c.serial_number AS serial, c.claim_name AS name, ${HOLDER_NAME('$3')} AS holder FROM claims.claim c ${HOLDER}
        WHERE c.serial_number IN (${CLAIMS_ON('x.candidate_id = $1', '$2')}) ORDER BY c.serial_number`,
      [id, Number(await getSetting(db, 'cell_min_overlap_acres')), await getSetting(db, 'masked_claimant_label')]
    )
  ).rows;
  c.hasPrivate = c.cells.some((x) => x.facts.private >= 0.01);
  c.inStudyArea = c.cells.some((x) => x.facts.study >= 0.01);
  c.metalsOnly = c.cells.some((x) => inDoubt(x.facts, c));
  // Not mapped, unless it is known for every cell: then yes or no.
  const minerals = (key, from) => (c.cells.some((x) => x.facts[key] >= from) ? 'yes' : c.cells.some((x) => x.facts[key] === null || x.facts.unknown + x.facts.unclear >= 0.01) ? 'not mapped' : 'no');
  c.split = minerals('split', 0.01);
  c.unshown = minerals('unshown', UNSHOWN_FROM);
  const unmapped = unmappedFor(await unmappedOn(db, [...new Set(c.cells.map((x) => x.section))]), c);
  c.unmapped = unmapped.closing.map((w) => w.case_number);
  c.named = (await namedOnCandidates(db, id)).map((n) => ({ serial: n.serial_number, name: n.claim_name }));
  c.platCheck = unmapped.doubtful.length > 0 || c.cells.some((x) => platCheck(x.facts, c));
  const places = await readPlaces(db, id);
  for (const x of c.cells) Object.assign(x, places.get(x.id));
  Object.assign(c, describe(c.cells));
  const counties = await readCounties(db, id);
  c.county = counties === null ? 'not loaded yet' : counties.all.join('; ') || 'not known';
  c.countyNear = counties === null ? '' : counties.near.join('; ');
  for (const x of c.cells) x.county = counties === null ? 'not loaded yet' : counties.cells.get(x.id)?.join('; ') ?? 'not known';
  c.outlined = day(c.outlined_at);
  c.checked = day(new Date());
  return c;
}

// What every file says about itself.
// All of it has to fit a field of a Shapefile, 254 bytes: of the two warnings about closures, the stronger.
const warningOf = (c) => (c.partClaimed > 0 ? 'Partly claimed: active claims lie in its quarter sections. ' : c.named.length > 0 ? 'Active claims drawn elsewhere name its sections. ' : '') + (c.unmapped.length > 0 ? 'A withdrawal without an outline may close it. ' : c.platCheck ? 'Part of it may not be open, and a claim there could be void. ' : '') + NOTICE;
const noticeOf = (c) => (c.holding_note ? c.holding_note + ' ' : '') + warningOf(c);

const claimText = (k) => k.serial + ' ' + (k.name || '(no name)') + ', ' + (k.holder || 'holder not known');
// As many as go whole into a field of a Shapefile, 254 bytes, and how many do not.
function fitting(texts, what = 'claims') {
  for (let n = texts.length; n > 0; n -= 1) {
    const text = texts.slice(0, n).join('; ') + (n < texts.length ? '; and ' + (texts.length - n) + ' more, see the GeoJSON or KML' : '');
    if (Buffer.byteLength(text) <= 254) return text;
  }
  return texts.length === 0 ? '' : texts.length + ' ' + what + ', see the GeoJSON or KML';
}
// A section with many parts is named without them, so that the field always says where the ground is.
const shortLegal = (c) => fitting(c.sections.map((s) => (Buffer.byteLength(s.text) > 190 ? s.short + ', parts: see the cells' : s.text)), 'sections');
const round = (n) => (n === null ? null : Math.round(n));
const facts = (c) => ({
  name: c.name, commodity: c.commodity, status: c.status, county: c.county, county_line_near: c.countyNear, legal_description: c.legal, acres: Math.round(c.acres * 100) / 100, cells: c.cells.length,
  evidence: c.evidence.rank ?? 0, recent_claims_km: c.close === null ? null : Math.round(c.close.metres / 100) / 10, room_for_claims: c.room, availability: round(c.availability), outlined: c.outlined, checked: c.checked,
  conflicts: c.conflicts, private_land: c.hasPrivate ? 'yes' : 'no', study_area: c.inStudyArea ? 'yes' : 'no',
  private_over_federal_minerals: c.split, federal_land_minerals_not_shown: c.unshown, closed_except_to_metals: c.metalsOnly ? 'yes' : 'no',
  withdrawals_without_outline: c.unmapped.join('; '), cells_partly_claimed: c.partClaimed, active_claims: c.claims.map(claimText).join('; '),
  claims_named_here_drawn_elsewhere: c.named.map((k) => k.serial + ' ' + (k.name || '(no name)')).join('; '),
});

// --------------------------------------------------------------- GeoJSON

function geojson(c) {
  return Buffer.from(JSON.stringify({
    type: 'FeatureCollection',
    name: c.name,
    features: [{
      type: 'Feature', id: c.id, geometry: c.shape,
      properties: { ...facts(c), notice: noticeOf(c), quarter_quarters: c.cells.map((x) => x.section + ' ' + x.label + (x.approximate ? ' (approximate)' : '')).join('; ') },
    }],
  }, null, 1));
}

// ------------------------------------------------------------------- KML

// Characters XML cannot hold are left out.
// eslint-disable-next-line no-control-regex
const xml = (value) => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[<>&"']/g, (ch) => '&#' + ch.charCodeAt(0) + ';');

function kml(c) {
  const ring = (points) => '<LinearRing><coordinates>' + points.map(([x, y]) => x + ',' + y).join(' ') + '</coordinates></LinearRing>';
  const polygons = (shape) => '<MultiGeometry>' + shape.coordinates.map(([outer, ...holes]) =>
    '<Polygon><outerBoundaryIs>' + ring(outer) + '</outerBoundaryIs>' + holes.map((h) => '<innerBoundaryIs>' + ring(h) + '</innerBoundaryIs>').join('') + '</Polygon>').join('') + '</MultiGeometry>';
  const data = (values) => '<ExtendedData>' + Object.entries(values).filter(([, v]) => v !== null).map(([k, v]) => '<Data name="' + k + '"><value>' + xml(v) + '</value></Data>').join('') + '</ExtendedData>';
  const f = facts(c);
  return Buffer.from('<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>' + xml(c.name) + '</name>' +
    '<Style id="outline"><LineStyle><color>ff1a28b0</color><width>3</width></LineStyle><PolyStyle><color>401a28b0</color></PolyStyle></Style>' +
    '<Style id="cell"><LineStyle><color>ffffffff</color><width>1</width></LineStyle><PolyStyle><fill>0</fill></PolyStyle></Style>' +
    '<Placemark><name>' + xml(c.name) + '</name><description>' + xml(c.commodity + ', ' + f.acres + ' acres. ' + c.legal + '. County: ' + c.county + '. ' + (c.countyNear ? 'The line of ' + c.countyNear + ' is within 200 metres: check in which county it lies. ' : '') + (c.conflicts > 0 ? c.conflicts + ' of its cells now overlap a claim or closed ground. ' : '') +
      (c.hasPrivate ? 'Holds private land: possible, not recommended. ' : '') + (c.split === 'yes' ? 'Holds private land over federal minerals: special rules apply. ' : '') + (c.unshown === 'yes' ? 'Federal minerals open to claims are not shown under all of its federal land. ' : '') +
      (c.metalsOnly ? 'Holds ground closed except to metals. ' + c.metals_doubt + ' ' : '') + (c.inStudyArea ? 'In a Wilderness Study Area: stricter surface rules. ' : '') + noticeOf(c)) +
    '</description><styleUrl>#outline</styleUrl>' + data(f) + polygons(c.shape) + '</Placemark>' +
    '<Folder><name>Quarter-quarter sections</name>' + c.cells.map((x) => '<Placemark><name>' + xml(x.label) + '</name><styleUrl>#cell</styleUrl>' +
      data({ legal_description: x.legal, county: x.county, section: x.section, acres: x.acres, approximate: x.approximate ? 'yes' : 'no', conflict: x.conflict }) + polygons(x.shape) + '</Placemark>').join('') +
    '</Folder></Document></kml>\n');
}

// ------------------------------------------------------------- Shapefile

const WGS84 = 'GEOGCS["GCS_WGS_1984",DATUM["D_WGS_1984",SPHEROID["WGS_1984",6378137.0,298.257223563]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]]';
const POLYGON = 5;

function shpParts(shapes) {
  const boxOf = (points) => points.reduce((b, [x, y]) => [Math.min(b[0], x), Math.min(b[1], y), Math.max(b[2], x), Math.max(b[3], y)], [Infinity, Infinity, -Infinity, -Infinity]);
  const records = shapes.map((shape) => {
    // Shapefiles run outer rings clockwise and holes the other way: the reverse of GeoJSON.
    const rings = shape.coordinates.flat().map((r) => [...r].reverse());
    const points = rings.flat();
    const body = Buffer.alloc(44 + 4 * rings.length + 16 * points.length);
    body.writeInt32LE(POLYGON, 0);
    boxOf(points).forEach((v, i) => body.writeDoubleLE(v, 4 + 8 * i));
    body.writeInt32LE(rings.length, 36);
    body.writeInt32LE(points.length, 40);
    let start = 0;
    rings.forEach((r, i) => { body.writeInt32LE(start, 44 + 4 * i); start += r.length; });
    points.forEach(([x, y], i) => { body.writeDoubleLE(x, 44 + 4 * rings.length + 16 * i); body.writeDoubleLE(y, 52 + 4 * rings.length + 16 * i); });
    return body;
  });
  const box = boxOf(shapes.flatMap((s) => s.coordinates.flat(2)));
  // Lengths and offsets are counted in 16-bit words.
  const header = (bytes) => {
    const h = Buffer.alloc(100);
    h.writeInt32BE(9994, 0);
    h.writeInt32BE(bytes / 2, 24);
    h.writeInt32LE(1000, 28);
    h.writeInt32LE(POLYGON, 32);
    box.forEach((v, i) => h.writeDoubleLE(v, 36 + 8 * i));
    return h;
  };
  let offset = 100;
  const shp = [];
  const shx = [];
  records.forEach((body, i) => {
    const head = Buffer.alloc(8);
    head.writeInt32BE(i + 1, 0);
    head.writeInt32BE(body.length / 2, 4);
    shp.push(head, body);
    const entry = Buffer.alloc(8);
    entry.writeInt32BE(offset / 2, 0);
    entry.writeInt32BE(body.length / 2, 4);
    shx.push(entry);
    offset += 8 + body.length;
  });
  return { shp: Buffer.concat([header(offset), ...shp]), shx: Buffer.concat([header(100 + 8 * records.length), ...shx]) };
}

// `fields`: [name of at most 10 letters, 'C' text or 'N' number, width, decimals].
function dbf(fields, rows, day) {
  const cut = (text, width) => { // never in the middle of a character
    let end = Buffer.from(text);
    while (end.length > width) { text = [...text].slice(0, -1).join(''); end = Buffer.from(text); }
    return end;
  };
  const size = 1 + fields.reduce((sum, f) => sum + f[2], 0);
  const head = Buffer.alloc(32 + 32 * fields.length + 1);
  head[0] = 3;
  const [year, month, date] = day.split('-').map(Number);
  head[1] = year - 1900; head[2] = month; head[3] = date;
  head.writeUInt32LE(rows.length, 4);
  head.writeUInt16LE(head.length, 8);
  head.writeUInt16LE(size, 10);
  fields.forEach(([name, type, width, decimals = 0], i) => {
    const at = 32 + 32 * i;
    head.write(name, at, 'ascii');
    head.write(type, at + 11, 'ascii');
    head[at + 16] = width;
    head[at + 17] = decimals;
  });
  head[head.length - 1] = 0x0d;
  const body = rows.map((row) => {
    const record = Buffer.alloc(size, 0x20);
    let at = 1;
    fields.forEach(([, type, width, decimals = 0], i) => {
      const value = row[i];
      if (value !== null && value !== undefined) {
        if (type === 'N') record.write(Number(value).toFixed(decimals).padStart(width).slice(-width), at, 'ascii');
        else cut(String(value), width).copy(record, at);
      }
      at += width;
    });
    return record;
  });
  return Buffer.concat([head, ...body, Buffer.from([0x1a])]);
}

function shapefile(c) {
  const f = facts(c);
  const layer = (name, shapes, fields, rows) => {
    const { shp, shx } = shpParts(shapes);
    return [[name + '.shp', shp], [name + '.shx', shx], [name + '.dbf', dbf(fields, rows, c.checked)], [name + '.prj', Buffer.from(WGS84)], [name + '.cpg', Buffer.from('UTF-8')]];
  };
  const base = fileName(c);
  return zip([
    ...layer(base + '_outline', [c.shape],
      [['NAME', 'C', 120], ['COMMODITY', 'C', 40], ['STATUS', 'C', 12], ['COUNTY', 'C', 254], ['COUNTYNEAR', 'C', 254], ['MERIDIAN', 'C', 80], ['LEGAL', 'C', 254], ['ACRES', 'N', 12, 2], ['CELLS', 'N', 6], ['EVIDENCE', 'N', 4], ['RECENTKM', 'N', 6, 1], ['ROOM', 'N', 6], ['AVAILABLE', 'N', 4], ['CONFLICTS', 'N', 6], ['PRIVATE', 'C', 3], ['STUDYAREA', 'C', 3], ['SPLITEST', 'C', 10], ['NOTSHOWN', 'C', 10], ['METALSONLY', 'C', 3], ['PARTCLAIM', 'N', 6], ['CLAIMS', 'C', 254], ['NAMEDHERE', 'C', 254], ['OUTLINED', 'C', 10], ['CHECKED', 'C', 10], ['HOLDING', 'C', 254], ['NOTICE', 'C', 254]],
      [[f.name, f.commodity, f.status, f.county, f.county_line_near, c.meridian, shortLegal(c), f.acres, f.cells, f.evidence, f.recent_claims_km, f.room_for_claims, f.availability, f.conflicts, f.private_land, f.study_area, f.private_over_federal_minerals, f.federal_land_minerals_not_shown, f.closed_except_to_metals, f.cells_partly_claimed, fitting(c.claims.map(claimText)), fitting(c.named.map((k) => k.serial)), f.outlined, f.checked, c.holding_note, warningOf(c)]]),
    ...layer(base + '_cells', c.cells.map((x) => x.shape),
      [['CELL', 'C', 40], ['SECTION', 'C', 40], ['LABEL', 'C', 40], ['LEGAL', 'C', 254], ['COUNTY', 'C', 254], ['ACRES', 'N', 10, 2], ['APPROX', 'C', 3], ['CONFLICT', 'C', 10], ['PARTCLAIM', 'C', 3]],
      c.cells.map((x) => [x.id, x.section, x.label, x.legal, x.county, x.acres, x.approximate ? 'yes' : 'no', x.conflict, stateOf(x.facts, c) === 'part_claimed' ? 'yes' : 'no'])),
  ]);
}

function zip(files) {
  const parts = [];
  const directory = [];
  let offset = 0;
  for (const [name, data] of files) {
    const packed = zlib.deflateRawSync(data);
    const label = Buffer.from(name);
    // The fields the two headers share: version 2.0, names in UTF-8, deflated, 1 January 1980.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(0x0800, 2);
    common.writeUInt16LE(8, 4);
    common.writeUInt16LE(0x21, 8);
    common.writeUInt32LE(crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(label.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), common, label, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from([0x50, 0x4b, 1, 2, 20, 0]), common, tail, label]));
    parts.push(local);
    offset += local.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, central, end]);
}

const TABLE = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (data) => { let c = 0xffffffff; for (const byte of data) c = TABLE[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// ------------------------------------------------------------------- file

// Letters, digits and hyphens only: safe as a file name everywhere.
const fileName = (c) => c.name.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'candidate-' + c.id;

async function exportCandidate(db, id, format) {
  if (!Object.hasOwn(FORMATS, format)) throw refuse(404, 'There is no such format.');
  if (!Number.isInteger(id)) throw refuse(404, 'There is no such candidate.');
  const c = await readForExport(db, id);
  return { name: fileName(c) + '.' + format, type: FORMATS[format].type, data: FORMATS[format].make(c) };
}

module.exports = { exportCandidate, shortLegal };
