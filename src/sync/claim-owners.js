// One row per claim saying who holds it and at what tier, in claims.claim_owner.
//
// Tiers (HANDOFF section 5): a large tracked company, another tracked company,
// an untracked claimant, Private Individuals. A claim held by several counts
// once, at its highest tier; that holder is the lead holder. Between holders
// of the same tier the one holding more claims leads.
//
// A company is large when the owner says so (claims.company.is_large), else
// when its market capitalization is over meta.setting large_company_usd.
//
// It reads nothing from outside the database. It runs after the listings and
// the inferred owners, and again whenever the company table is edited.
// syncClaimOwners opens its own transaction and needs one connection, not a
// pool; inside a transaction of your own call rebuildClaimOwners instead.
'use strict';

const { inTransaction } = require('../db');
const { recordSync, getSetting } = require('./run');

const SOURCE = 'claim_owners';
const TIERS = ['large', 'tracked', 'untracked', 'private']; // highest first

// The tier of one claimant `a` with its company `co` (which may be missing).
const TIER_SQL = `CASE WHEN a.is_masked THEN 'private'
       WHEN co.is_tracked AND coalesce(co.is_large, co.market_cap_usd > $1::numeric) THEN 'large'
       WHEN co.is_tracked THEN 'tracked'
       ELSE 'untracked' END`;

const count = (n) => Number(n).toLocaleString('en-US');

// Rebuilds claims.claim_owner. Call it inside a transaction.
// With `claimantIds`, only the claims those claimants hold are worked out
// again: enough after a company or a claimant's link was edited. With `serials`, only those claims.
async function rebuildClaimOwners(db, { claimantIds = null, serials = null } = {}) {
  const large = Number(await getSetting(db, 'large_company_usd'));
  const scope = serials ?? claimantIds;
  const only = serials ? 'serial_number = ANY($3::text[])' : claimantIds
    ? 'serial_number IN (SELECT serial_number FROM claims.claim_holder WHERE claimant_id = ANY($3::int[]))'
    : 'true';
  if (!scope) {
    // A new spelling or customer number of a name the owner has ruled on takes
    // the same ruling: that company, or none.
    await db.query(
      `UPDATE claims.claimant a SET company_id = ruled.company_id, company_basis = 'owner'
         FROM (SELECT name_norm, min(company_id) AS company_id FROM claims.claimant
                WHERE company_basis = 'owner' AND NOT is_masked GROUP BY name_norm
               HAVING count(DISTINCT coalesce(company_id, 0)) = 1) ruled
        WHERE a.name_norm = ruled.name_norm AND a.company_basis IS DISTINCT FROM 'owner' AND NOT a.is_masked`
    );
    // Else one of a name that is linked to one company follows it.
    await db.query(
      `UPDATE claims.claimant a SET company_id = known.company_id, company_basis = 'same_name'
         FROM (SELECT name_norm, min(company_id) AS company_id FROM claims.claimant
                WHERE company_id IS NOT NULL AND NOT is_masked GROUP BY name_norm
               HAVING count(DISTINCT company_id) = 1) known
        WHERE a.name_norm = known.name_norm AND a.company_basis IS NULL AND NOT a.is_masked`
    );
  }
  await db.query('DELETE FROM claims.claim_owner WHERE ' + only.replace('$3', '$1'), scope ? [scope] : []);
  await db.query(
    `INSERT INTO claims.claim_owner (serial_number, location_date, next_payment_due, holders, is_inferred,
                                     has_masked, claimant_id, company_id, tier)
     WITH current AS (
       SELECT * FROM claims.claim_holder WHERE is_current AND basis IN ('source', 'inferred')
     ), held AS (
       SELECT claimant_id, count(*) AS held FROM current GROUP BY claimant_id
     ), holder AS (
       SELECT h.serial_number, h.claimant_id, h.basis, h.location_date, h.next_payment_due,
              a.is_masked, CASE WHEN NOT a.is_masked THEN a.company_id END AS company_id, ${TIER_SQL} AS tier, n.held
         FROM current h
         JOIN held n USING (claimant_id)
         JOIN claims.claimant a ON a.id = h.claimant_id
         LEFT JOIN claims.company co ON co.id = a.company_id
        WHERE ${only.replace('serial_number', 'h.serial_number')}
     ), per_claim AS (
       SELECT serial_number, min(location_date) AS location_date,
              -- A listing holds the odd mistyped year (3035): a date over five years ahead is not kept.
              max(next_payment_due) FILTER (WHERE next_payment_due < current_date + interval '5 years') AS next_payment_due,
              count(*)::int AS holders, bool_and(basis = 'inferred') AS is_inferred, bool_or(is_masked) AS has_masked,
              (array_agg(jsonb_build_array(claimant_id, company_id, tier)
                         ORDER BY array_position($2::text[], tier), held DESC, claimant_id))[1] AS lead
         FROM holder GROUP BY serial_number
     )
     SELECT c.serial_number, p.location_date, p.next_payment_due, coalesce(p.holders, 0),
            coalesce(p.is_inferred, false), coalesce(p.has_masked, false),
            (p.lead->>0)::int, (p.lead->>1)::int, p.lead->>2
       FROM claims.claim c LEFT JOIN per_claim p USING (serial_number)
      WHERE ${only.replace('serial_number', 'c.serial_number')}`,
    scope ? [large, TIERS, scope] : [large, TIERS]
  );
  if (scope) return null;
  const tally = (
    await db.query(
      `SELECT count(*)::int AS claims, count(*) FILTER (WHERE o.holders = 0)::int AS unheld,
              ${TIERS.map((t) => `count(*) FILTER (WHERE o.tier = '${t}')::int AS ${t}`).join(', ')}
         FROM claims.claim_owner o JOIN claims.claim c USING (serial_number) WHERE c.is_open`
    )
  ).rows[0];
  return tally;
}

function syncClaimOwners(db) {
  return recordSync(db, SOURCE, async (source, runId, { finish }) => {
    const result = await inTransaction(db, async () => {
      const t = await rebuildClaimOwners(db);
      const merged = {
        read: t.claims,
        message: 'Active claims by tier of their lead holder: large company ' + count(t.large) + ', tracked company ' +
          count(t.tracked) + ', untracked ' + count(t.untracked) + ', Private Individuals ' + count(t.private) +
          ', no holder known ' + count(t.unheld) + '.',
      };
      await finish(merged);
      return merged;
    });
    await db.query('VACUUM (ANALYZE) claims.claim_owner').catch(() => {});
    return result;
  });
}

module.exports = { syncClaimOwners, rebuildClaimOwners, TIERS, TIER_SQL };
