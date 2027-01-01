// Names the owner gives to claims no listing names yet. The owner looks one claim of a staking up at BLM and says who holds it: that claim is
// confirmed, the others of the staking are inferred from it. One claim spoke rightly for its batch in 99.7% of 123,000 claims (tested on
// 1 January 2027: same name stem, within 25 km, entered at most 14 days apart). A prefix met later is only a suggestion: it was right 80% of the time.
//
// Kept as holders with basis 'inferred', method 'confirmed' or 'batch', so a listing takes over as it does from any inferred holder.
// src/sync/inferred-owners.js gives them again at each sync. The functions that write run inside the edit of src/companies/companies.js.
'use strict';

const { stemSql } = require('./sync/inferred-owners');
const { normalizeName } = require('./sync/claimants');
const { getSetting, today } = require('./sync/run');

const refuse = (status, message) => Object.assign(new Error(message), { status });
const NEAR_KM = 25; // of one batch or one staker with the same prefix
const NEAR_DAYS = 14;
const CLUE_KM = 10;
const SECOND_FROM = 20; // claims from which on a second one, from the far end, is worth a look
const MOST_ROWS = 50;
const LISTED = (claim) => `EXISTS (SELECT 1 FROM claims.claim_holder s WHERE s.serial_number = ${claim} AND s.basis = 'source' AND s.is_current)`;

// A claim to name: active, in no listing, and not named by the owner yet. A name given before is undone first, never overwritten.
const FREE = (claim) => `${claim}.is_open AND NOT ${LISTED(claim + '.serial_number')} AND NOT EXISTS (SELECT 1 FROM claims.claim_naming_claim g WHERE g.serial_number = ${claim}.serial_number)`;

// Of a claim `k` of claims.claim_naming_claim: a listing names holders, and none is the one the owner named, nor of the same company.
const DIFFERS = `(${LISTED('k.serial_number')} AND NOT EXISTS (
    SELECT 1 FROM claims.claim_naming kn JOIN claims.claimant mine ON mine.id = kn.claimant_id, claims.claim_holder s JOIN claims.claimant theirs ON theirs.id = s.claimant_id
     WHERE kn.id = k.naming_id AND s.serial_number = k.serial_number AND s.basis = 'source' AND s.is_current
       AND (theirs.name_norm = mine.name_norm OR (theirs.company_id = mine.company_id AND NOT theirs.is_masked AND NOT mine.is_masked))))`;

const km = (a, b) => `ST_DistanceSphere(ST_MakePoint(${a}), ST_MakePoint(${b})) <= ${NEAR_KM * 1000}`;

// The namings the owner made, the newest first; `where` on n (naming) and a (its claimant).
async function readNamings(db, where = 'true', params = []) {
  const label = await getSetting(db, 'masked_claimant_label');
  return (await db.query(
    `SELECT n.id, CASE WHEN a.is_masked THEN $${params.length + 1} ELSE a.name_raw END AS name, a.is_masked AS "isPrivate", a.company_id AS "companyId", CASE WHEN NOT a.is_masked THEN a.name_norm END AS norm,
            n.stem, n.geo_state AS state, to_char(n.named_at, 'YYYY-MM-DD') AS day, t.*
       FROM claims.claim_naming n JOIN claims.claimant a ON a.id = n.claimant_id
       CROSS JOIN LATERAL (
         SELECT count(*)::int AS claims, coalesce(array_agg(k.serial_number ORDER BY k.serial_number) FILTER (WHERE k.is_checked), '{}') AS checked,
                count(*) FILTER (WHERE ${LISTED('k.serial_number')})::int AS listed, count(*) FILTER (WHERE ${DIFFERS})::int AS differs,
                (SELECT coalesce(array_agg(DISTINCT CASE WHEN o.is_masked THEN $${params.length + 1} ELSE o.name_raw END), '{}') FROM claims.claim_naming_claim k JOIN claims.claim_holder s USING (serial_number) JOIN claims.claimant o ON o.id = s.claimant_id
                  WHERE k.naming_id = n.id AND s.basis = 'source' AND s.is_current AND ${DIFFERS}) AS "listedAs"
           FROM claims.claim_naming_claim k WHERE k.naming_id = n.id) t
      WHERE ${where} ORDER BY n.named_at DESC, n.id DESC`, [...params, label]
  )).rows;
}

// What the owner needs to name the claims of one staking, or null where that is no staking.
//   claims    how many no listing names; `samples` of them to look up at BLM
//   holder    whom the app has inferred, to confirm or correct
//   siblings  other rows of the same batch; `before` who was named for the same prefix near here; `near` who holds the listed claims around
//   named     the namings its claims have
async function readNaming(db, id) {
  const row = (await db.query("SELECT id, holder_kind, holder, geo_state, first_day, last_day, lon, lat FROM app.activity WHERE id = $1 AND kind = 'staking'", [id])).rows[0];
  if (!row) return null;
  const open = (await db.query(
    `SELECT c.serial_number AS serial, c.claim_name AS name, h.name_raw AS holder FROM app.activity_claim m JOIN claims.claim c USING (serial_number)
       LEFT JOIN LATERAL (SELECT CASE WHEN NOT a.is_masked THEN a.name_raw END AS name_raw FROM claims.claim_holder x JOIN claims.claimant a ON a.id = x.claimant_id
                            WHERE x.serial_number = c.serial_number AND x.basis = 'inferred' AND x.is_current LIMIT 1) h ON true
      WHERE m.activity_id = $1 AND m.kind = 'staking' AND ${FREE('c')} ORDER BY c.serial_number`, [id]
  )).rows;
  const named = await readNamings(db, 'n.id IN (SELECT k.naming_id FROM claims.claim_naming_claim k JOIN app.activity_claim m USING (serial_number) WHERE m.activity_id = $1)', [id]);
  const answer = { claims: open.length, samples: [], holder: null, siblings: [], before: [], near: [], named };
  if (open.length === 0) return answer;
  answer.samples = [open[0], ...(open.length >= SECOND_FROM ? [open.at(-1)] : [])].map(({ serial, name }) => ({ serial, name }));
  answer.holder = open.find((c) => c.holder)?.holder ?? null;
  if (row.holder_kind !== 'unknown') return answer;

  if (row.holder !== null && row.lon !== null) {
    const here = [row.holder, row.geo_state, row.lon, row.lat];
    answer.siblings = (await db.query(
      `SELECT a.id::float8 AS id, a.n, to_char(a.first_day, 'YYYY-MM-DD') AS "firstDay", to_char(a.last_day, 'YYYY-MM-DD') AS "lastDay" FROM app.activity a
        WHERE a.kind = 'staking' AND a.holder_kind = 'unknown' AND a.holder = $1 AND a.geo_state = $2 AND a.id <> $5 AND a.lon IS NOT NULL AND ${km('a.lon, a.lat', '$3::float8, $4::float8')}
          AND a.first_day <= $7::date + ${NEAR_DAYS} AND a.last_day >= $6::date - ${NEAR_DAYS}
          AND EXISTS (SELECT 1 FROM app.activity_claim m JOIN claims.claim c USING (serial_number) WHERE m.activity_id = a.id AND ${FREE('c')})
        ORDER BY a.last_day, a.id LIMIT ${MOST_ROWS - 1}`, [...here, id, row.first_day, row.last_day]
    )).rows;
    answer.before = (await db.query(
      `SELECT * FROM (SELECT DISTINCT ON (a.id) CASE WHEN NOT a.is_masked THEN a.name_raw END AS name, a.is_masked AS "isPrivate", to_char(n.named_at, 'YYYY-MM-DD') AS day FROM claims.claim_naming n JOIN claims.claimant a ON a.id = n.claimant_id
         WHERE n.stem = $1 AND n.geo_state = $2 AND n.lon IS NOT NULL AND ${km('n.lon, n.lat', '$3::float8, $4::float8')} ORDER BY a.id, n.named_at DESC) x ORDER BY day DESC LIMIT 3`, here
    )).rows;
  }
  if (row.lon !== null) {
    answer.near = (await db.query(
      `WITH around AS MATERIALIZED (
         SELECT c.serial_number, ${stemSql('c.claim_name')} AS stem FROM claims.claim c
          WHERE c.is_open AND c.geom && ST_Expand(ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326), ${CLUE_KM} / (111.3 * cos(radians($2::float8))), ${CLUE_KM} / 111.3)
            AND ST_DWithin(c.geom::geography, ST_SetSRID(ST_MakePoint($1::float8, $2::float8), 4326)::geography, ${CLUE_KM * 1000}))
       SELECT mode() WITHIN GROUP (ORDER BY a.name_raw) AS name, max(co.name) AS company, count(DISTINCT r.serial_number)::int AS claims, count(DISTINCT r.serial_number) FILTER (WHERE r.stem = $3)::int AS "sameName"
         FROM around r JOIN claims.claim_holder h USING (serial_number) JOIN claims.claimant a ON a.id = h.claimant_id AND NOT a.is_masked LEFT JOIN claims.company co ON co.id = a.company_id
        WHERE h.basis = 'source' AND h.is_current GROUP BY a.name_norm ORDER BY "sameName" DESC, claims DESC, name LIMIT 3`, [row.lon, row.lat, row.holder]
    )).rows;
  }
  return answer;
}

// Names to pick from while the owner types: claimants by their own name or that of their company, each in its most used spelling.
async function findNames(db, typed) {
  const q = typeof typed === 'string' ? typed.trim().slice(0, 100) : '';
  if (q.length < 2) return [];
  const like = q.replace(/[\\%_]/g, '\\$&') + '%';
  return (await db.query(
    `SELECT mode() WITHIN GROUP (ORDER BY a.name_raw) AS name, max(co.name) AS company FROM claims.claimant a LEFT JOIN claims.company co ON co.id = a.company_id
      WHERE NOT a.is_masked AND (a.name_raw ILIKE $1 OR a.name_raw ILIKE '% ' || $1 OR co.name ILIKE $1)
      GROUP BY a.name_norm ORDER BY bool_or(a.name_raw ILIKE $1) DESC, count(a.company_id) > 0 DESC, name LIMIT 12`, [like]
  )).rows;
}

// --------------------------------------------------------------- what is written

// The claimant of a typed name: one the app has, in the spelling typed or the one most used, else a new one.
async function claimantOf(db, name) {
  const norm = normalizeName(name);
  if (norm === '' || /^X+$/.test(norm)) throw refuse(400, 'That is not the name of a claimant. Choose Private individual where BLM hides the name.');
  const known = (await db.query(
    `SELECT a.id FROM claims.claimant a WHERE a.name_norm = $1 AND NOT a.is_masked
      ORDER BY a.name_raw = upper($2) DESC, (SELECT count(*) FROM claims.claim_holder h WHERE h.claimant_id = a.id AND h.is_current) DESC, a.id LIMIT 1`, [norm, name]
  )).rows[0];
  if (known) return known.id;
  // A company the owner follows, typed by its own name.
  const company = (await db.query('SELECT id, name FROM claims.company')).rows.filter((c) => normalizeName(c.name) === norm);
  return (await db.query(
    "INSERT INTO claims.claimant (name_raw, name_norm, company_id, company_basis, is_from_owner) VALUES (upper($1), $2, $3, CASE WHEN $3::int IS NOT NULL THEN 'owner' END, true) RETURNING id",
    [name, norm, company.length === 1 ? company[0].id : null]
  )).rows[0].id;
}

// Names only the owner had given, once nothing bears them.
async function sweep(db) {
  await db.query(
    `DELETE FROM claims.claimant a WHERE a.is_from_owner AND a.customer_id IS NULL AND NOT EXISTS (SELECT 1 FROM claims.claim_holder h WHERE h.claimant_id = a.id)
        AND NOT EXISTS (SELECT 1 FROM claims.claim_naming n WHERE n.claimant_id = a.id) AND NOT EXISTS (SELECT 1 FROM claims.claim_naming_claim k WHERE k.was_claimant_id = a.id)`
  );
}
const forget = (db, serials) => db.query("DELETE FROM claims.claim_holder WHERE basis = 'inferred' AND inferred_method IN ('confirmed', 'batch') AND serial_number = ANY ($1)", [serials]);

// { activityIds: rows of the Activity page, checked: serial numbers looked up, name } or { ..., isPrivate: true }.
async function nameClaims(db, { activityIds, checked, name, isPrivate }) {
  const rows = (await db.query("SELECT id::float8 AS id, holder, holder_kind, geo_state, lon, lat FROM app.activity WHERE kind = 'staking' AND id = ANY ($1::bigint[])", [activityIds])).rows;
  if (rows.length < activityIds.length) throw refuse(409, 'A sync has grouped these claims anew. Load the page again.');
  const claims = (await db.query(
    `SELECT c.serial_number AS serial, ${stemSql('c.claim_name')} AS stem FROM app.activity_claim m JOIN claims.claim c USING (serial_number)
      WHERE m.kind = 'staking' AND m.activity_id = ANY ($1::bigint[]) AND ${FREE('c')}`, [activityIds]
  )).rows;
  if (claims.length === 0) throw refuse(409, 'These claims have a listed holder or a name of yours by now. Load the page again. To change a name you gave, undo it first.');
  const serials = claims.map((c) => c.serial);
  if (!checked.every((s) => serials.includes(s))) throw refuse(409, 'The claim you looked up is no longer among those without a holder. Load the page again.');

  const claimantId = isPrivate ? (await db.query('SELECT id FROM claims.claimant WHERE is_masked')).rows[0]?.id : await claimantOf(db, name);
  if (!claimantId) throw refuse(409, 'No listing has been read yet. Run a sync first.');
  const tally = new Map();
  for (const { stem } of claims) if (stem) tally.set(stem, (tally.get(stem) ?? 0) + 1);
  const stem = [...tally].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const at = rows.find((r) => r.id === activityIds[0]);
  const { id } = (await db.query('INSERT INTO claims.claim_naming (claimant_id, stem, geo_state, lon, lat) VALUES ($1, $2, $3, $4, $5) RETURNING id', [claimantId, stem, at.geo_state, at.lon, at.lat])).rows[0];
  await db.query(
    `INSERT INTO claims.claim_naming_claim AS k (serial_number, naming_id, is_checked, was_claimant_id, was_method, was_support, was_compared)
     SELECT s, $2, s = ANY ($3), h.claimant_id, h.inferred_method, h.inferred_support, h.inferred_compared FROM unnest($1::text[]) AS s
       LEFT JOIN claims.claim_holder h ON h.serial_number = s AND h.basis = 'inferred' AND h.is_current AND h.inferred_method IN ('name_stem', 'neighbours')`, [serials, id, checked]
  );
  await db.query("UPDATE claims.claim_holder SET is_current = false WHERE basis = 'inferred' AND is_current AND serial_number = ANY ($1)", [serials]);
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen, is_current, inferred_method)
     SELECT serial_number, $2, 'inferred', 'claims_inferred', $3, $3, true, CASE WHEN is_checked THEN 'confirmed' ELSE 'batch' END FROM claims.claim_naming_claim WHERE naming_id = $1
     ON CONFLICT (serial_number, claimant_id, basis) DO UPDATE SET last_seen = EXCLUDED.last_seen, is_current = true, source_code = EXCLUDED.source_code,
        inferred_method = EXCLUDED.inferred_method, inferred_support = NULL, inferred_compared = NULL`, [id, claimantId, today()]
  );
  return { result: { id, claims: serials.length }, serials, names: await normsOf(db, claimantId) };
}
const normsOf = async (db, id) => (await db.query('SELECT name_norm FROM claims.claimant WHERE id = $1 AND NOT is_masked', [id])).rows.map((r) => r.name_norm);

// The claims go back to whom the app had inferred before, or to nobody. What a listing says by now stays.
async function undoNaming(db, id) {
  const naming = (await db.query('SELECT claimant_id FROM claims.claim_naming WHERE id = $1', [id])).rows[0];
  if (!naming) throw refuse(404, 'That name was undone already. Load the page again.');
  const was = (await db.query('SELECT serial_number, was_claimant_id, was_method, was_support, was_compared FROM claims.claim_naming_claim WHERE naming_id = $1', [id])).rows;
  const serials = was.map((w) => w.serial_number);
  const names = await normsOf(db, naming.claimant_id);
  await forget(db, serials);
  await db.query(
    `INSERT INTO claims.claim_holder (serial_number, claimant_id, basis, source_code, first_seen, last_seen, is_current, inferred_method, inferred_support, inferred_compared)
     SELECT k.serial_number, k.was_claimant_id, 'inferred', 'claims_inferred', $2, $2, true, k.was_method, k.was_support, k.was_compared
       FROM claims.claim_naming_claim k JOIN claims.claim c USING (serial_number) WHERE k.naming_id = $1 AND k.was_claimant_id IS NOT NULL AND c.is_open AND NOT ${LISTED('k.serial_number')}
     ON CONFLICT (serial_number, claimant_id, basis) DO UPDATE SET last_seen = EXCLUDED.last_seen, is_current = true`, [id, today()]
  );
  await db.query('DELETE FROM claims.claim_naming WHERE id = $1', [id]);
  await sweep(db);
  return { result: { undone: id, claims: serials.length }, serials, names };
}

// What the page sends, checked.
function namingFields(body) {
  const ids = body?.activityIds;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MOST_ROWS || !ids.every((n) => Number.isSafeInteger(n) && n > 0)) throw refuse(400, 'No staking was sent.');
  const { checked } = body;
  if (!Array.isArray(checked) || checked.length === 0 || checked.length > 20 || !checked.every((s) => typeof s === 'string' && s.length <= 40)) throw refuse(400, 'Tick the claim you looked up at BLM.');
  const isPrivate = body.isPrivate === true;
  const name = typeof body.name === 'string' ? body.name.replace(/\s+/g, ' ').trim() : '';
  if (!isPrivate && name === '') throw refuse(400, 'Type the claimant as BLM shows it, or choose Private individual.');
  if (name.length > 300 || /[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/.test(name)) throw refuse(400, 'That name cannot be kept.');
  return { activityIds: [...new Set(ids)], checked: [...new Set(checked)], name, isPrivate };
}

module.exports = { readNaming, readNamings, findNames, nameClaims, undoNaming, namingFields, DIFFERS };
