// Gives a probable owner to active claims that no listing names yet, stored in
// claims.claim_holder with basis 'inferred'.
//
// What the owner named on the Activity page goes before all (src/namings.js). Then two methods, the stronger first:
//   name_stem   other claims with the same name stem ('WR 191' -> 'WR') in the
//               same township have a listed owner, and nearly all agree
//   neighbours  the claims whose footprints adjoin this one nearly all have
//               the same listed owner. Off unless the setting
//               inferred_owner_neighbour_min_support is above 0: tested on
//               20,000 claims on 24 December 2026 it named the right owner
//               79% of the time, against 98% for the name stem
// An inferred holder ends when a listing names the real one, when the claim
// closes, or when the claims around it no longer support it. It reads nothing
// from outside the database, so it runs after the claims and claimant syncs.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting, today } = require('./run');

const SOURCE = 'claims_inferred';
// Footprints this close count as adjoining: about 50 metres, in degrees.
const ADJOINING = 0.0005;

// 'WR 191' -> 'WR', 'RH #33' -> 'RH', 'APACHE NO. 1' -> 'APACHE', '12' -> null.
const stemSql = (column) => String.raw`nullif(upper(regexp_replace(regexp_replace(
  ${column}, '(\s+NO\.?)?[\s#.\-]*\d+\s*[A-Z]?\s*$', '', 'i'), '\s+', ' ', 'g')), '')`;
// 'NV 21 0450N 0700E 032 A NWNE|...' -> 'NV 21 0450N 0700E'.
const townshipSql = (column) => String.raw`substring(${column} FROM '^[A-Z]{2} \d\d \d{4}[NS] \d{4}[EW]')`;

const count = (n) => Number(n).toLocaleString('en-US');

async function prepare(db) {
  await db.query('DROP TABLE IF EXISTS pg_temp.infer_claim, pg_temp.infer_owner, pg_temp.infer_ballot, pg_temp.infer_winner, pg_temp.infer_result');
  await db.query(
    `CREATE TEMP TABLE infer_claim AS
     SELECT c.serial_number, ${stemSql('c.claim_name')} AS stem, ${townshipSql('c.land_description')} AS township,
            c.geom,
            EXISTS (SELECT 1 FROM claims.claim_holder h
                     WHERE h.serial_number = c.serial_number AND h.basis = 'source' AND h.is_current) AS known
       FROM claims.claim c WHERE c.is_open`
  );
  await db.query('CREATE UNIQUE INDEX ON infer_claim (serial_number)');
  await db.query('CREATE INDEX ON infer_claim USING gist (geom) WHERE known');
  await db.query('ANALYZE infer_claim');
  // Who holds each claim with a listed owner. Spellings of one name count as one owner.
  await db.query(
    `CREATE TEMP TABLE infer_owner AS
     SELECT h.serial_number, h.claimant_id, c.name_norm, c.is_masked
       FROM claims.claim_holder h
       JOIN claims.claimant c ON c.id = h.claimant_id
       JOIN infer_claim k USING (serial_number)
      WHERE h.basis = 'source' AND h.is_current`
  );
  await db.query('CREATE INDEX ON infer_owner (serial_number)');
  await db.query('ANALYZE infer_owner');
  await db.query(
    `CREATE TEMP TABLE infer_ballot (grp text NOT NULL, serial_number text NOT NULL, claimant_id integer NOT NULL,
                                     name_norm text NOT NULL, is_masked boolean NOT NULL)`
  );
  await db.query('CREATE TEMP TABLE infer_winner (grp text PRIMARY KEY, claimant_id integer, support integer, compared integer)');
  await db.query(
    `CREATE TEMP TABLE infer_result (serial_number text PRIMARY KEY, claimant_id integer NOT NULL,
                                     method text NOT NULL, support integer, compared integer)`
  );
}

// From the ballot, the owner of most claims in each group. A named owner wins
// a tie with the masked one, then the first by name. The claimant stored is
// the spelling of that owner found on most of the claims.
async function countBallot(db) {
  await db.query('TRUNCATE infer_winner');
  await db.query(
    `INSERT INTO infer_winner
     SELECT DISTINCT ON (n.grp) n.grp, s.claimant_id, n.support, t.compared
       FROM (SELECT grp, name_norm, bool_and(is_masked) AS is_masked, count(DISTINCT serial_number)::int AS support
               FROM infer_ballot GROUP BY 1, 2) n
       JOIN (SELECT grp, count(DISTINCT serial_number)::int AS compared FROM infer_ballot GROUP BY 1) t USING (grp)
       JOIN (SELECT DISTINCT ON (grp, name_norm) grp, name_norm, claimant_id
               FROM (SELECT grp, name_norm, claimant_id, count(*) AS claims
                       FROM infer_ballot GROUP BY 1, 2, 3) spelling
              ORDER BY grp, name_norm, claims DESC, claimant_id) s USING (grp, name_norm)
      ORDER BY n.grp, n.support DESC, n.is_masked, n.name_norm`
  );
  await db.query('TRUNCATE infer_ballot');
  await db.query('ANALYZE infer_winner');
}

// A claim the owner looked up at BLM, and the others of its batch. Not asked again of the claims around it: a prefix alone is no proof.
async function takeNamings(db) {
  await db.query(
    `INSERT INTO infer_result
     SELECT k.serial_number, n.claimant_id, CASE WHEN k.is_checked THEN 'confirmed' ELSE 'batch' END, NULL, NULL
       FROM claims.claim_naming_claim k JOIN claims.claim_naming n ON n.id = k.naming_id JOIN infer_claim u USING (serial_number) WHERE NOT u.known`
  );
}

async function inferFromNameStem(db, { minShare, minSupport }) {
  await db.query(
    `INSERT INTO infer_ballot
     SELECT k.township || '|' || k.stem, k.serial_number, o.claimant_id, o.name_norm, o.is_masked
       FROM infer_claim k JOIN infer_owner o USING (serial_number)
      WHERE k.known AND k.township IS NOT NULL AND k.stem IS NOT NULL`
  );
  await countBallot(db);
  await db.query(
    `INSERT INTO infer_result
     SELECT u.serial_number, w.claimant_id, 'name_stem', w.support, w.compared
       FROM infer_claim u JOIN infer_winner w ON w.grp = u.township || '|' || u.stem
      WHERE NOT u.known AND w.support >= $2 AND w.support * 100 >= w.compared * $1::numeric
        AND NOT EXISTS (SELECT 1 FROM infer_result r WHERE r.serial_number = u.serial_number)`,
    [minShare, minSupport]
  );
}

async function inferFromNeighbours(db, { minShare, minSupport }) {
  await db.query(
    `INSERT INTO infer_ballot
     SELECT u.serial_number, k.serial_number, o.claimant_id, o.name_norm, o.is_masked
       FROM infer_claim u
       JOIN infer_claim k ON k.known AND ST_DWithin(u.geom, k.geom, ${ADJOINING})
       JOIN infer_owner o ON o.serial_number = k.serial_number
      WHERE NOT u.known AND u.geom IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM infer_result r WHERE r.serial_number = u.serial_number)`
  );
  await countBallot(db);
  await db.query(
    `INSERT INTO infer_result
     SELECT w.grp, w.claimant_id, 'neighbours', w.support, w.compared
       FROM infer_winner w
      WHERE w.support >= $2 AND w.support * 100 >= w.compared * $1::numeric`,
    [minShare, minSupport]
  );
}

async function mergeResult(db, date) {
  const counts = (
    await db.query(
      `SELECT count(*) FILTER (WHERE h.serial_number IS NULL)::int AS new,
              count(*) FILTER (WHERE NOT h.is_current)::int AS returned
         FROM infer_result r
         LEFT JOIN claims.claim_holder h
           ON h.serial_number = r.serial_number AND h.claimant_id = r.claimant_id AND h.basis = 'inferred'`
    )
  ).rows[0];
  await db.query(
    `INSERT INTO claims.claim_holder AS h (serial_number, claimant_id, basis, source_code, first_seen, last_seen,
            is_current, inferred_method, inferred_support, inferred_compared)
     SELECT serial_number, claimant_id, 'inferred', $1, $2, $2, true, method, support, compared FROM infer_result
     ON CONFLICT (serial_number, claimant_id, basis) DO UPDATE
        SET last_seen = EXCLUDED.last_seen, is_current = true, source_code = EXCLUDED.source_code,
            inferred_method = EXCLUDED.inferred_method, inferred_support = EXCLUDED.inferred_support,
            inferred_compared = EXCLUDED.inferred_compared
      WHERE (h.is_current, h.last_seen, h.inferred_method, h.inferred_support, h.inferred_compared)
            IS DISTINCT FROM
            (true, EXCLUDED.last_seen, EXCLUDED.inferred_method, EXCLUDED.inferred_support, EXCLUDED.inferred_compared)`,
    [SOURCE, date]
  );
  // Never deleted: an inference that no longer holds is kept as history.
  const ended = await db.query(
    `UPDATE claims.claim_holder h SET is_current = false
      WHERE h.basis = 'inferred' AND h.is_current
        AND NOT EXISTS (SELECT 1 FROM infer_result r
                         WHERE r.serial_number = h.serial_number AND r.claimant_id = h.claimant_id)`
  );
  return { ...counts, ended: ended.rowCount };
}

function syncInferredOwners(db, arcgis, { date = today() } = {}) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => {
    const minShare = Number(await getSetting(db, 'inferred_owner_min_share'));
    const stemSupport = Number(await getSetting(db, 'inferred_owner_min_support'));
    const neighbourSupport = Number(await getSetting(db, 'inferred_owner_neighbour_min_support'));

    await prepare(db);
    const claims = (
      await db.query(
        `SELECT count(*)::int AS open, count(*) FILTER (WHERE known)::int AS known FROM infer_claim`
      )
    ).rows[0];
    if (claims.open === 0) throw new Error('load the active claims first: npm run sync -- claims');
    if (claims.known === 0) throw new Error('load the claimant names first: no active claim has a listed holder');

    await takeNamings(db);
    await inferFromNameStem(db, { minShare, minSupport: stemSupport });
    if (neighbourSupport > 0) await inferFromNeighbours(db, { minShare, minSupport: neighbourSupport });
    const found = (
      await db.query(
        `SELECT count(*) FILTER (WHERE method = 'name_stem')::int AS by_name,
                count(*) FILTER (WHERE method = 'neighbours')::int AS by_neighbours,
                count(*) FILTER (WHERE method IN ('confirmed', 'batch'))::int AS by_owner FROM infer_result`
      )
    ).rows[0];
    const unnamed = claims.open - claims.known;

    const result = await inTransaction(db, async () => {
      const merged = await mergeResult(db, date);
      const notes = [
        count(unnamed) + ' active claims have no listed holder: ' + (found.by_owner > 0 ? count(found.by_owner) + ' named by you, ' : '') + count(found.by_name) +
        ' inferred from the claim name, ' + count(found.by_neighbours) + ' from adjoining claims, ' +
        count(unnamed - found.by_owner - found.by_name - found.by_neighbours) + ' left unknown.',
      ];
      if (merged.returned > 0) notes.push(count(merged.returned) + ' earlier inferences apply again.');
      const outcome = {
        read: unnamed,
        new: merged.new,
        changed: merged.returned,
        closed: merged.ended,
        noShape: null,
        byName: found.by_name,
        byNeighbours: found.by_neighbours,
        message: notes.join(' '),
        warnings: [],
      };
      await finish(outcome);
      return outcome;
    });
    await db.query('DROP TABLE IF EXISTS infer_claim, infer_owner, infer_ballot, infer_winner, infer_result').catch(() => {});
    await db.query('ANALYZE claims.claim_holder').catch(() => {});
    return result;
  });
}

module.exports = { syncInferredOwners, stemSql, townshipSql };
