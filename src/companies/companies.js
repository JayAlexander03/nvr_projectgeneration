// The Companies page: stakers ranked, a profile for each, and the owner's edits.
//
// A staker is a parent company with the claimants linked to it, or, for a
// claimant linked to none, its normalised name. Private Individuals (the
// masked claimant) are one line of their own, outside the ranking.
//
// New claims are counted by the day BLM entered them (blm_created), on whole
// days in UTC. A claim held by two stakers counts for both; within one staker
// it counts once.
'use strict';

const { getSetting, LOCK_KEY } = require('../sync/run');
const { nameKey } = require('./review-file');
const { followClaims, PERIODS } = require('../sync/targets');
const { followGroups } = require('../sync/staking-groups');
const { followActivity, settleStakings } = require('../sync/activity');
const { readNamings, nameClaims, undoNaming, namingFields } = require('../namings');
const { markChanged } = require('../sync/scores');
const { rebuildClaimOwners } = require('../sync/claim-owners');

const CURRENT = "h.is_current AND h.basis IN ('source', 'inferred')";
const STAKER = `CASE WHEN a.is_masked THEN 'p' WHEN a.company_id IS NOT NULL THEN 'c' || a.company_id ELSE 'n' || a.name_norm END`;
const ENTERED = "(c.blm_created AT TIME ZONE 'UTC')::date";
const { keep } = require('../kept');
const { CLAIMS_DAY } = require('../claims-day');
const { readStakings, readStakingClaims } = require('../activity');
const { STATES } = require('../falling-open'); // those the map and Activity cover; this page counts claims anywhere

const TALLIES = 'claims by staker';

const COMPANY_COLUMNS = `co.id, co.name, co.ticker, co.exchange, co.market_cap_usd::float8 AS "marketCapUsd",
  to_char(co.market_cap_asof, 'YYYY-MM-DD') AS "marketCapAsof", co.is_private AS "isPrivate", co.is_tracked AS "isTracked",
  co.is_large AS "isLarge", co.kind, co.review_status AS "reviewStatus", co.identity_note AS "identityNote", co.website, co.notes`;

const tierOf = (company, largeUsd) => {
  if (!company.isTracked) return 'untracked';
  return (company.isLarge ?? company.marketCapUsd > largeUsd) ? 'large' : 'tracked';
};

// An error the page can show as it is.
const refuse = (status, message) => Object.assign(new Error(message), { status });

async function windows(db) {
  const days = Number(await getSetting(db, 'activity_window_days'));
  const altDays = Number(await getSetting(db, 'activity_window_alt_days'));
  const largeUsd = Number(await getSetting(db, 'large_company_usd'));
  return { days, altDays, largeUsd };
}

async function readStakers(db) {
  const w = await windows(db);
  // The search box reads them too, by the same key.
  const tallies = await keep(db, TALLIES, async () => (
    await db.query(
      `WITH held AS (
         SELECT DISTINCT ${STAKER} AS staker, h.serial_number
           FROM claims.claim_holder h JOIN claims.claimant a ON a.id = h.claimant_id
          WHERE ${CURRENT}
       )
       SELECT staker, count(*)::int AS open,
              count(*) FILTER (WHERE ${ENTERED} >= ${CLAIMS_DAY} - $1::int)::int AS recent,
              count(*) FILTER (WHERE ${ENTERED} >= ${CLAIMS_DAY} - $2::int)::int AS alt,
              count(*) FILTER (WHERE c.geo_state IS NOT NULL AND c.geo_state <> ALL (${STATES}))::int AS outside
         FROM held JOIN claims.claim c USING (serial_number)
        WHERE c.is_open GROUP BY staker`,
      [w.days, w.altDays]
    )
  ).rows);
  const tally = new Map(tallies.map((t) => [t.staker, t]));
  const counts = (key) => {
    const t = tally.get(key);
    return { open: t ? t.open : 0, recent: t ? t.recent : 0, alt: t ? t.alt : 0, outside: t ? t.outside : 0 };
  };

  const companies = (
    await db.query(
      `SELECT ${COMPANY_COLUMNS},
              (SELECT count(DISTINCT a.name_norm)::int FROM claims.claimant a WHERE a.company_id = co.id AND NOT a.is_masked) AS names
         FROM claims.company co`
    )
  ).rows;
  const names = (
    await db.query(
      `SELECT name_norm AS name, bool_or(company_basis = 'owner') AS ruled
         FROM claims.claimant WHERE company_id IS NULL AND NOT is_masked GROUP BY name_norm`
    )
  ).rows;

  const stakers = [
    ...companies.map((co) => ({
      key: 'c' + co.id, companyId: co.id, name: co.name, ticker: co.ticker, exchange: co.exchange,
      marketCapUsd: co.marketCapUsd, marketCapAsof: co.marketCapAsof, isPrivate: co.isPrivate,
      tier: tierOf(co, w.largeUsd), reviewStatus: co.reviewStatus, identityNote: co.identityNote, names: co.names, ...counts('c' + co.id),
    })),
    // A name that holds no active claim is of no interest until it is tagged.
    ...names.filter((n) => tally.has('n' + n.name)).map((n) => ({
      key: 'n' + n.name, companyId: null, name: n.name, tier: 'untracked', ruled: n.ruled, ...counts('n' + n.name),
    })),
  ];

  const totals = (
    await db.query(
      `SELECT count(*)::int AS open,
              count(*) FILTER (WHERE ${ENTERED} >= ${CLAIMS_DAY} - $1::int)::int AS recent,
              count(*) FILTER (WHERE ${ENTERED} >= ${CLAIMS_DAY} - $2::int)::int AS alt,
              count(*) FILTER (WHERE o.holders = 0)::int AS "unheldOpen",
              count(*) FILTER (WHERE o.holders = 0 AND ${ENTERED} >= ${CLAIMS_DAY} - $1::int)::int AS "unheldRecent",
              count(*) FILTER (WHERE o.holders = 0 AND ${ENTERED} >= ${CLAIMS_DAY} - $2::int)::int AS "unheldAlt",
              to_char(${CLAIMS_DAY} - $1::int, 'YYYY-MM-DD') AS "recentSince",
              to_char(${CLAIMS_DAY} - $2::int, 'YYYY-MM-DD') AS "altSince"
         FROM claims.claim c LEFT JOIN claims.claim_owner o USING (serial_number)
        WHERE c.is_open`,
      [w.days, w.altDays]
    )
  ).rows[0];
  const masked = await getSetting(db, 'masked_claimant_label');
  return { ...w, totals, private: { name: masked, ...counts('p') }, stakers };
}

// The profile of one staker: `filter` picks its claimant rows (alias a).
async function readProfile(db, filter, params) {
  const w = await windows(db);
  const claimants = (
    await db.query(
      `SELECT a.name_norm AS name, array_agg(DISTINCT a.name_raw ORDER BY a.name_raw) AS spellings,
              array_remove(array_agg(DISTINCT a.customer_id ORDER BY a.customer_id), NULL) AS "customerIds",
              array_remove(array_agg(DISTINCT a.company_basis), NULL) AS basis,
              (SELECT count(DISTINCT h.serial_number)::int
                 FROM claims.claim_holder h JOIN claims.claim c USING (serial_number)
                WHERE h.claimant_id = ANY(array_agg(a.id)) AND ${CURRENT} AND c.is_open) AS open
         FROM claims.claimant a WHERE ${filter}
        GROUP BY a.name_norm ORDER BY open DESC, a.name_norm`,
      params
    )
  ).rows;
  const held = `WITH held AS (
       SELECT h.serial_number, min(h.location_date) AS located, bool_and(h.basis = 'inferred') AS inferred, coalesce(bool_or(h.inferred_method IN ('confirmed', 'batch')), false) AS by_owner
         FROM claims.claim_holder h
        WHERE h.claimant_id IN (SELECT a.id FROM claims.claimant a WHERE ${filter}) AND ${CURRENT}
        GROUP BY h.serial_number
     ), mine AS (
       SELECT c.serial_number, c.claim_name, c.claim_type, c.geo_state, ${ENTERED} AS entered, held.located, held.inferred, held.by_owner
         FROM held JOIN claims.claim c USING (serial_number) WHERE c.is_open
     )`;
  const next = params.length + 1;
  const states = (
    await db.query(
      `${held}
       SELECT geo_state AS state, count(*)::int AS open,
              count(*) FILTER (WHERE entered >= ${CLAIMS_DAY} - $${next}::int)::int AS recent,
              count(*) FILTER (WHERE entered >= ${CLAIMS_DAY} - $${next + 1}::int)::int AS alt,
              count(*) FILTER (WHERE inferred)::int AS inferred
         FROM mine GROUP BY geo_state ORDER BY open DESC, geo_state`,
      [...params, w.days, w.altDays]
    )
  ).rows;
  const years = (
    await db.query(
      `${held}
       SELECT extract(year FROM located)::int AS year, count(*)::int AS claims
         FROM mine GROUP BY 1 ORDER BY 1`,
      params
    )
  ).rows;
  const latest = (
    await db.query(
      `${held}
       SELECT serial_number AS serial, claim_name AS name, claim_type AS type, geo_state AS state,
              to_char(entered, 'YYYY-MM-DD') AS entered, to_char(located, 'YYYY-MM-DD') AS located, inferred, by_owner AS "byOwner"
         FROM mine ORDER BY entered DESC NULLS LAST, serial_number DESC LIMIT 25`,
      params
    )
  ).rows;
  const sum = (field) => states.reduce((total, s) => total + s[field], 0);
  return {
    days: w.days, altDays: w.altDays, claimants, states, years, latest,
    outside: (await db.query(`SELECT coalesce(array_agg(s), '{}') AS list FROM unnest($1::text[]) AS s WHERE s::char(2) <> ALL (${STATES})`, [states.map((s) => s.state).filter(Boolean)])).rows[0].list,
    totals: { open: sum('open'), recent: sum('recent'), alt: sum('alt'), inferred: sum('inferred') },
  };
}

async function readCompany(db, id) {
  const company = (await db.query(`SELECT ${COMPANY_COLUMNS} FROM claims.company co WHERE co.id = $1`, [id])).rows[0];
  if (!company) return null;
  const { largeUsd } = await windows(db);
  const profile = await readProfile(db, 'a.company_id = $1 AND NOT a.is_masked', [id]);
  return { kind: 'company', company: { ...company, tier: tierOf(company, largeUsd) }, largeUsd, ...profile, stakings: await readStakings(db, { companyId: id }), namings: await readNamings(db, 'a.company_id = $1 AND NOT a.is_masked', [id]) };
}

async function readName(db, name) {
  const known = (
    await db.query(
      `SELECT bool_or(company_basis = 'owner') AS ruled FROM claims.claimant
        WHERE name_norm = $1 AND company_id IS NULL AND NOT is_masked HAVING count(*) > 0`,
      [name]
    )
  ).rows[0];
  if (!known) return null;
  const profile = await readProfile(db, 'a.name_norm = $1 AND a.company_id IS NULL AND NOT a.is_masked', [name]);
  return { kind: 'name', name, ruled: known.ruled === true, ...profile, stakings: await readStakings(db, { name }), namings: await readNamings(db, 'a.name_norm = $1 AND a.company_id IS NULL AND NOT a.is_masked', [name]) };
}

// ------------------------------------------------------------------ edits

const text = (value, label, max, required = false) => {
  if (value === undefined || value === null || value === '') {
    if (required) throw refuse(400, label + ' is needed.');
    return null;
  }
  if (typeof value !== 'string') throw refuse(400, label + ' must be text.');
  const trimmed = value.replace(/\s+/g, ' ').trim();
  if (/[\u0000-\u001f\u007f\u200b-\u200f\ufeff]/.test(trimmed)) throw refuse(400, label + ' holds a character that cannot be kept.');
  if (trimmed === '') {
    if (required) throw refuse(400, label + ' is needed.');
    return null;
  }
  if (trimmed.length > max) throw refuse(400, label + ' is too long (' + max + ' characters at most).');
  return trimmed;
};

const flag = (value, label, fallback) => {
  if (value === undefined) return fallback;
  if (typeof value !== 'boolean') throw refuse(400, label + ' must be yes or no.');
  return value;
};

// A website as typed, with or without https://.
function address(value) {
  const typed = text(value, 'The website', 300);
  if (typed === null) return null;
  let url = null;
  try { url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(typed) ? typed : 'https://' + typed); } catch { /* told below */ }
  if (!url || !['http:', 'https:'].includes(url.protocol) || !/^[^.]+(\.[^.]+)+$/.test(url.hostname) || url.username || url.password || url.href.length > 400) {
    throw refuse(400, 'The website must be an address such as www.example.com.');
  }
  return url.href;
}

// What the owner may set on a company, checked. Throws an error with a status.
function companyFields(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw refuse(400, 'No company was sent.');
  const raw = body.marketCapUsd === undefined || body.marketCapUsd === '' ? null : body.marketCapUsd;
  if (raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw) || Math.round(raw) < 1 || raw > 1e13)) {
    throw refuse(400, 'The market capitalization must be a figure above zero.');
  }
  const cap = raw === null ? null : Math.round(raw);
  let asof = body.marketCapAsof === undefined || body.marketCapAsof === '' ? null : body.marketCapAsof;
  if (cap === null) asof = null;
  else if (asof === null) throw refuse(400, 'A market capitalization needs the date it was read.');
  if (asof !== null) {
    const parsed = typeof asof === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asof) ? new Date(asof + 'T00:00:00Z') : null;
    if (!parsed || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== asof) {
      throw refuse(400, 'The date of the market capitalization is not a date.');
    }
    if (parsed.getTime() > Date.now() + 86400000) throw refuse(400, 'The date of the market capitalization is in the future.');
    if (parsed.getUTCFullYear() < 1990) throw refuse(400, 'The date of the market capitalization is too old to be meant.');
  }
  const isLarge = body.isLarge === undefined ? null : body.isLarge;
  if (isLarge !== null && typeof isLarge !== 'boolean') throw refuse(400, 'Large must be yes, no or left to the figure.');
  return {
    name: text(body.name, 'A name', 200, true),
    ticker: text(body.ticker, 'The ticker', 20),
    exchange: text(body.exchange, 'The exchange', 40),
    marketCapUsd: cap,
    marketCapAsof: asof,
    isPrivate: flag(body.isPrivate, 'Private', false),
    isTracked: flag(body.isTracked, 'Tracked', true),
    isLarge,
    notes: text(body.notes, 'The notes', 2000),
    website: address(body.website),
  };
}

const companyId = (value) => {
  if (!Number.isInteger(value) || value < 1 || value > 2147483647) throw refuse(400, 'That is not a company.');
  return value;
};

function createCompanies(pool) {
  let edits = 0;
  let cached = null;

  // The ranking reads every holder, so it is kept until a sync or an edit.
  async function stakers() {
    const stamp = (
      await pool.query(
        `SELECT coalesce((SELECT max(id) FROM meta.sync_run WHERE status IN ('ok', 'warning')), 0) || ' ' || ${CLAIMS_DAY} AS stamp`
      )
    ).rows[0].stamp + ' ' + edits;
    if (!cached || cached.stamp !== stamp) {
      const reading = readStakers(pool);
      cached = { stamp, reading };
      reading.catch(() => { if (cached && cached.reading === reading) cached = null; });
    }
    return cached.reading;
  }

  // One edit: a single connection, one transaction, never beside a sync, and
  // the claims of the claimants it touched get their owner worked out again,
  // or only the claims it says (`serials`).
  async function edit(work) {
    const db = await pool.connect();
    try {
      await db.query('BEGIN');
      // Another edit holds the lock for a moment, a sync for many minutes: wait briefly, then say so.
      let locked = false;
      for (let tries = 0; !locked && tries < 20; tries += 1) {
        if (tries > 0) await new Promise((resolve) => setTimeout(resolve, 150));
        locked = (await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok;
      }
      if (!locked) throw refuse(409, 'A sync is running. Try again when it has finished.');
      const { result, claimantIds = null, serials = null, names = [] } = await work(db);
      if ((serials ?? claimantIds).length > 0) {
        await rebuildClaimOwners(db, { claimantIds, serials });
        // A tier weighs in the closeness to recent claims, through recent claims only.
        const weighs = await db.query(
          `SELECT 1 FROM claims.claim c ${serials ? 'WHERE c.serial_number = ANY ($1)' : `JOIN claims.claim_holder h USING (serial_number)
            WHERE h.claimant_id = ANY ($1) AND ${CURRENT}`} AND c.is_open AND ${ENTERED} >= ${CLAIMS_DAY} - $2::int LIMIT 1`,
          [serials ?? claimantIds, Math.max(...PERIODS)]
        );
        const regrouped = await followGroups(db, claimantIds, serials); // first: which claims count as near rests on the groups
        if (weighs.rowCount > 0) await followClaims(db, claimantIds, serials, regrouped);
        if (serials) await settleStakings(db, serials, names); else await followActivity(db, claimantIds);
        // The map can colour every claim by tier, old ones too, so its tiles are drawn anew.
        await markChanged(db);
      }
      await db.query('COMMIT');
      edits += 1;
      return result;
    } catch (err) {
      await db.query('ROLLBACK').catch(() => {});
      if (err.code === '23505') throw refuse(409, 'Another company already has that name.');
      throw err;
    } finally {
      db.release();
    }
  }

  const claimantsOf = async (db, id) =>
    (await db.query('SELECT id FROM claims.claimant WHERE company_id = $1', [id])).rows.map((r) => r.id);

  const nameTaken = async (db, name, exceptId) => {
    const taken = await db.query('SELECT 1 FROM claims.company WHERE upper(name) = upper($1) AND id IS DISTINCT FROM $2', [name, exceptId]);
    if (taken.rowCount > 0) throw refuse(409, 'Another company already has that name.');
  };

  const values = (f) => [f.name, f.ticker, f.exchange, f.marketCapUsd, f.marketCapAsof, f.isPrivate, f.isTracked, f.isLarge, f.notes, f.website];

  function addCompany(body) {
    const f = companyFields(body);
    return edit(async (db) => {
      await nameTaken(db, f.name, null);
      const { id } = (
        await db.query(
          `INSERT INTO claims.company (name, ticker, exchange, market_cap_usd, market_cap_asof, is_private, is_tracked,
                                       is_large, notes, website, review_status)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'owner') RETURNING id`,
          values(f)
        )
      ).rows[0];
      return { result: { id }, claimantIds: [] };
    });
  }

  // Saving a company makes it the owner's: a reload of the review file leaves it alone.
  function saveCompany(id, body) {
    companyId(id);
    const f = companyFields(body);
    return edit(async (db) => {
      const { largeUsd } = await windows(db);
      const before = (await db.query(`SELECT ${COMPANY_COLUMNS} FROM claims.company co WHERE co.id = $1`, [id])).rows[0];
      await nameTaken(db, f.name, id);
      const saved = await db.query(
        `UPDATE claims.company
            SET name = $2, ticker = $3, exchange = $4, market_cap_usd = $5, market_cap_asof = $6, is_private = $7,
                is_tracked = $8, is_large = $9, notes = $10, website = $11, review_status = 'owner', updated_at = now()
          WHERE id = $1`,
        [id, ...values(f)]
      );
      if (saved.rowCount === 0) throw refuse(404, 'That company is no longer there.');
      // Only its tier reaches the claims. A website or a note is saved at once.
      return { result: { id }, claimantIds: tierOf(before, largeUsd) === tierOf(f, largeUsd) ? [] : await claimantsOf(db, id) };
    });
  }

  // Its claimants go back to having no company. Those the owner had tagged to
  // it stay the owner's ("no parent company"), so a reload of the review file
  // does not link them to what it proposes. A company that came from the file
  // is remembered, so a reload does not bring it back.
  function deleteCompany(id) {
    companyId(id);
    return edit(async (db) => {
      const claimantIds = await claimantsOf(db, id);
      await db.query("UPDATE claims.claimant SET company_id = NULL, company_basis = CASE WHEN company_basis = 'owner' THEN 'owner' END WHERE company_id = $1", [id]);
      const gone = await db.query('DELETE FROM claims.company WHERE id = $1 RETURNING review_key, name', [id]);
      if (gone.rowCount === 0) throw refuse(404, 'That company is no longer there.');
      if (gone.rows[0].review_key) {
        // By its name too: a ticker the file corrects later must not bring it back.
        await db.query('INSERT INTO claims.company_review_dropped (review_key) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [[gone.rows[0].review_key, nameKey(gone.rows[0].name)]]);
      }
      return { result: { deleted: id }, claimantIds };
    });
  }

  // Links every spelling of a claimant name to a company, or (company null)
  // records that the owner looked and it has none.
  function tagName(body) {
    if (!body || typeof body !== 'object') throw refuse(400, 'No claimant was sent.');
    const name = text(body.name, 'A claimant name', 300, true);
    const id = body.companyId === null ? null : companyId(body.companyId);
    return edit(async (db) => {
      if (id !== null && (await db.query('SELECT 1 FROM claims.company WHERE id = $1', [id])).rowCount === 0) {
        throw refuse(404, 'That company is no longer there.');
      }
      const tagged = await db.query(
        `UPDATE claims.claimant SET company_id = $2, company_basis = 'owner'
          WHERE name_norm = $1 AND NOT is_masked RETURNING id`,
        [name, id]
      );
      if (tagged.rowCount === 0) throw refuse(404, 'No claimant has that name.');
      return { result: { name, companyId: id }, claimantIds: tagged.rows.map((r) => r.id) };
    });
  }

  return {
    stakers,
    company: (id) => readCompany(pool, id),
    name: (name) => readName(pool, name),
    stakingClaims: (id) => readStakingClaims(pool, id),
    addCompany, saveCompany, deleteCompany, tagName,
    namings: () => readNamings(pool),
    nameClaims: async (body) => { const fields = namingFields(body); return edit((db) => nameClaims(db, fields)); },
    undoNaming: async (id) => edit((db) => undoNaming(db, companyId(id))),
  };
}

module.exports = { TALLIES, createCompanies, companyFields, readStakers };
