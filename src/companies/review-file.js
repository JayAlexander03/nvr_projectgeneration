// Loads docs/claimant-company-review.csv into claims.company as provisional
// companies, and links the claimants it names.
//
// The file lists the 275 largest claimants (by normalised name) with a parent
// company, ticker and market capitalization proposed by research in December
// 2026. The owner decided on 25 December 2026 to load the proposals as
// provisional and correct them in the app. So a reload never touches a
// company the owner has confirmed or edited (review_status 'owner'), nor a
// claimant the owner has linked or unlinked (company_basis 'owner').
'use strict';

const { inTransaction } = require('../db');
const { normalizeName } = require('../sync/claimants');

// RFC 4180: quoted cells may hold commas, line breaks and doubled quotes.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  const src = String(text).replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c !== '"') cell += c;
      else if (src[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      rows.push(row); row = [];
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((v) => v.trim() !== ''));
  if (!head) return [];
  return body.map((r) => Object.fromEntries(head.map((name, i) => [name.trim(), (r[i] ?? '').trim()])));
}

// '2026-12-24' as it is, '2026-09' as the first of that month, anything else empty.
function capDate(text) {
  const m = /^(\d{4})-(\d{2})(?:-(\d{2}))?/.exec(text);
  if (!m) return null;
  const date = m[1] + '-' + m[2] + '-' + (m[3] ?? '01');
  const parsed = new Date(date + 'T00:00:00Z');
  // 30 February parses, as 2 March: only a date that reads back the same is real.
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date ? date : null;
}

// 'AngloGold Ashanti plc (inferred from address)' -> 'AngloGold Ashanti plc'.
const plainName = (parent) => parent.replace(/\s*[(;:].*$/s, '').trim();

// What stands for a company without a ticker.
const nameKey = (name) => 'name ' + (normalizeName(name) || name.toUpperCase());

const answer = (text) => (/^(y|yes)$/i.test(text) ? true : /^(n|no)$/i.test(text) ? false : null);

// The companies the file proposes, one per ticker (or per name when there is
// none), each with the normalised claimant names it holds. Rows keep the
// file's order, largest claimant first, so the first row of a company names it.
// Returns { companies, repeated, undated, badFigures }.
function companiesProposed(rows) {
  const found = new Map();
  const keyOfName = new Map();
  const seen = new Set();
  const notes = { repeated: [], undated: [], badFigures: [] };
  for (const r of rows) {
    const claimant = r.claimant;
    // Where the owner named the parent, only the owner's columns describe it:
    // the research's ticker and figures belong to the parent it proposed.
    const owners = Boolean(r.YOUR_parent);
    const parent = owners ? r.YOUR_parent : r.checked_parent;
    const ticker = (owners ? r.YOUR_ticker : r.YOUR_ticker || r.checked_ticker) || '';
    if (!parent || !claimant) continue;
    const name = plainName(parent);
    if (!name) continue;
    if (seen.has(claimant)) { notes.repeated.push(claimant); continue; }
    seen.add(claimant);

    const norm = normalizeName(name) || name.toUpperCase();
    // A row without a ticker joins the company of that name that has one.
    const key = ticker ? 'ticker ' + ticker.toUpperCase() : keyOfName.get(norm) ?? nameKey(name);
    if (!keyOfName.has(norm)) keyOfName.set(norm, key);

    const figure = owners ? '' : r.market_cap_usd_m.replace(/,/g, '');
    const cap = Number(figure);
    const hasCap = figure !== '' && Number.isFinite(cap) && cap > 0;
    if (figure !== '' && !hasCap) notes.badFigures.push(claimant);
    const asof = hasCap ? capDate(r.market_cap_date) : null;
    if (hasCap && !asof) notes.undated.push(claimant);
    const tracked = answer(r.YOUR_track_yes_no);

    if (!found.has(key)) {
      const isPrivate = !owners && (/^private$/i.test(r.checked_exchange) || (!ticker && !r.checked_exchange));
      found.set(key, {
        key, name, ticker: ticker || null,
        exchange: owners || isPrivate ? null : r.checked_exchange || null,
        marketCapUsd: null, marketCapAsof: null, isPrivate, isTracked: true,
        // Without a figure, the research's "over US$100 million: yes" stands in.
        isLarge: !owners && figure === '' && r.over_100m === 'yes' ? true : null,
        kind: !owners && r.kind && r.kind !== 'unknown' ? r.kind : null,
        identityNote: owners ? 'named by the owner in the review file'
          : [r.checked_status, parent !== name ? parent : ''].filter(Boolean).join(': ') || null,
        claimants: [],
      });
    }
    const company = found.get(key);
    company.claimants.push(claimant);
    if (tracked === false) company.isTracked = false;
    // Rows of one company may give different figures: the newest dated one is kept.
    if (hasCap && (company.marketCapUsd === null || (asof && (!company.marketCapAsof || asof > company.marketCapAsof)))) {
      company.marketCapUsd = Math.round(cap * 1e6);
      company.marketCapAsof = asof;
    }
  }
  // Two keys can propose one name: keep the names unique.
  const names = new Set();
  for (const company of found.values()) {
    while (names.has(company.name.toUpperCase())) company.name += ' (' + (company.ticker ?? 'second entry') + ')';
    names.add(company.name.toUpperCase());
  }
  return { companies: [...found.values()], ...notes };
}

// A company whose key the file changed (a new ticker, a new name) keeps its row, and with it its alerts and what the owner set.
// First the one of the same name; then, for a company the owner never saved, the one its claimants were linked to.
async function followKeys(db, proposed) {
  const keys = proposed.map((c) => c.key);
  const isNew = async (c) => (await db.query('SELECT 1 FROM claims.company WHERE review_key = $1', [c.key])).rowCount === 0;
  const follow = (id, key) => db.query('UPDATE claims.company SET review_key = $2 WHERE id = $1', [id, key]);
  for (const c of proposed) {
    if (!(await isNew(c))) continue;
    const old = (await db.query('SELECT id FROM claims.company WHERE upper(name) = upper($1) AND review_key IS NOT NULL AND review_key <> ALL ($2)', [c.name, keys])).rows[0];
    if (old) await follow(old.id, c.key);
  }
  for (const c of proposed) {
    if (!(await isNew(c))) continue;
    const old = (await db.query(
      `SELECT o.id FROM claims.company o JOIN claims.claimant a ON a.company_id = o.id AND a.company_basis = 'review_file'
        WHERE o.review_status = 'provisional' AND o.review_key IS NOT NULL AND o.review_key <> ALL ($2) AND a.name_norm = ANY ($1)
        GROUP BY o.id ORDER BY min(array_position($1, a.name_norm)) LIMIT 1`, [c.claimants, keys]
    )).rows[0];
    if (old) await follow(old.id, c.key);
  }
}

// Alerts remember claims by serial number and company. What was told of a claimant's claims is not told again under its next company.
async function carryAlerts(db, moved) {
  await db.query(
    `INSERT INTO app.alert_item (kind, item_id)
     SELECT DISTINCT 'claim_company', h.serial_number || ':' || a.company_id
       FROM (SELECT split_part(item_id, ':', 1) AS serial_number, split_part(item_id, ':', 2)::int AS company_id FROM app.alert_item WHERE kind = 'claim_company') i
       JOIN claims.claim_holder h ON h.serial_number = i.serial_number AND h.is_current
       JOIN claims.claimant a ON a.id = h.claimant_id AND a.company_id IS NOT NULL
      WHERE NOT EXISTS (SELECT 1 FROM claims.company c WHERE c.id = i.company_id)
         OR EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS m (claimant int, was int) WHERE m.claimant = a.id AND m.was = i.company_id)
     ON CONFLICT DO NOTHING`, [JSON.stringify(moved)]
  );
}

// Returns { companies, added, updated, kept, dropped, claimantsLinked, unlinked, removed, movedFromOwner, namesNotFound, repeated, undated, badFigures }.
async function loadReviewFile(db, csvText) {
  const { companies: proposed, ...notes } = companiesProposed(parseCsv(csvText));
  return inTransaction(db, async () => {
    const result = { companies: proposed.length, added: 0, updated: 0, kept: 0, dropped: 0, claimantsLinked: 0, unlinked: 0, removed: [], movedFromOwner: [],
      namesNotFound: [], ...notes };
    const droppedKeys = new Set((await db.query('SELECT review_key FROM claims.company_review_dropped')).rows.map((r) => r.review_key));
    const wanted = proposed.filter((c) => !droppedKeys.has(c.key) && !droppedKeys.has(nameKey(c.name)));
    result.dropped = proposed.length - wanted.length;
    await followKeys(db, wanted);
    const before = (await db.query("SELECT a.id, a.company_id AS was, c.name, c.review_status AS status FROM claims.claimant a JOIN claims.company c ON c.id = a.company_id WHERE a.company_basis = 'review_file'")).rows;
    for (const c of wanted) {
      // Found by the file's key; a company loaded before the key existed, by its name.
      const existing = (
        await db.query(
          'SELECT id, review_status FROM claims.company WHERE review_key = $1 ' +
          "UNION ALL SELECT id, review_status FROM claims.company WHERE review_key IS NULL AND review_status = 'provisional' AND upper(name) = upper($2) LIMIT 1",
          [c.key, c.name]
        )
      ).rows[0];
      const values = [c.ticker, c.exchange, c.marketCapUsd, c.marketCapAsof, c.isPrivate, c.isTracked,
        c.isLarge, c.kind, c.identityNote, c.key];
      let id;
      if (!existing) {
        // A name the owner already uses for another company: say whose proposal this one is.
        const taken = await db.query('SELECT 1 FROM claims.company WHERE upper(name) = upper($1)', [c.name]);
        const name = taken.rowCount > 0 ? c.name + ' (from the review file' + (c.ticker ? ', ' + c.ticker : '') + ')' : c.name;
        id = (
          await db.query(
            `INSERT INTO claims.company (name, ticker, exchange, market_cap_usd, market_cap_asof, is_private,
                                         is_tracked, is_large, kind, identity_note, review_key, review_status)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'provisional') RETURNING id`,
            [name, ...values]
          )
        ).rows[0].id;
        result.added += 1;
      } else if (existing.review_status === 'provisional') {
        id = existing.id;
        // A company the owner saved is 'owner', so this name is still the file's. It stays when another company has the new one.
        await db.query(
          `UPDATE claims.company
              SET name = CASE WHEN EXISTS (SELECT 1 FROM claims.company o WHERE upper(o.name) = upper($12) AND o.id <> $1) THEN name ELSE $12 END, ticker = $2, exchange = $3, market_cap_usd = $4, market_cap_asof = $5, is_private = $6,
                  is_tracked = $7, is_large = $8, kind = $9, identity_note = $10, review_key = $11, updated_at = now()
            WHERE id = $1`,
          [id, ...values, c.name]
        );
        result.updated += 1;
      } else {
        id = existing.id; // the owner's: left as it is, but claimants may still be linked to it
        await db.query('UPDATE claims.company SET review_key = $2 WHERE id = $1 AND review_key IS NULL', [id, c.key]);
        result.kept += 1;
      }
      for (const norm of c.claimants) {
        const linked = await db.query(
          `UPDATE claims.claimant SET company_id = $1, company_basis = 'review_file'
            WHERE name_norm = $2 AND NOT is_masked
              -- The owner's word on a name covers every spelling of it, also one that arrived later.
              AND NOT EXISTS (SELECT 1 FROM claims.claimant o WHERE o.name_norm = $2 AND o.company_basis = 'owner')`,
          [id, norm]
        );
        result.claimantsLinked += linked.rowCount;
        if (linked.rowCount === 0) {
          const known = await db.query('SELECT 1 FROM claims.claimant WHERE name_norm = $1 LIMIT 1', [norm]);
          if (known.rowCount === 0) result.namesNotFound.push(norm);
        }
      }
    }
    // Links and companies an earlier version of the file proposed and this one does not. What the owner set stays.
    const linked = wanted.flatMap((c) => c.claimants);
    if (proposed.length > 0) {
      result.unlinked = (await db.query("UPDATE claims.claimant SET company_id = NULL, company_basis = NULL WHERE company_basis IN ('review_file', 'same_name') AND name_norm <> ALL ($1) AND NOT EXISTS (SELECT 1 FROM claims.claimant o WHERE o.name_norm = claimant.name_norm AND o.company_basis = 'owner')", [linked])).rowCount;
      const now = new Map((await db.query('SELECT id, company_id FROM claims.claimant WHERE id = ANY ($1)', [before.map((b) => b.id)])).rows.map((r) => [r.id, r.company_id]));
      const moved = before.filter((b) => now.get(b.id) !== null && now.get(b.id) !== b.was);
      result.movedFromOwner = [...new Set(moved.filter((b) => b.status === 'owner').map((b) => b.name))];
      // The alerts of a company that is about to go lead to the one that took over its claimants.
      await db.query(
        `UPDATE app.alert SET company_id = m.new FROM (SELECT DISTINCT ON (was) was, new FROM jsonb_to_recordset($1::jsonb) AS t (was int, new int) ORDER BY was) m
          WHERE company_id = m.was AND NOT EXISTS (SELECT 1 FROM claims.claimant a WHERE a.company_id = m.was)
            AND EXISTS (SELECT 1 FROM claims.company c WHERE c.id = m.was AND c.review_status = 'provisional' AND c.review_key IS NOT NULL AND c.review_key <> ALL ($2))`,
        [JSON.stringify(moved.map((b) => ({ was: b.was, new: now.get(b.id) }))), wanted.map((c) => c.key)]
      );
      result.removed = (await db.query(
        `DELETE FROM claims.company c WHERE review_status = 'provisional' AND review_key IS NOT NULL AND review_key <> ALL ($1)
            AND NOT EXISTS (SELECT 1 FROM claims.claimant a WHERE a.company_id = c.id) RETURNING name`, [wanted.map((c) => c.key)]
      )).rows.map((r) => r.name);
      await carryAlerts(db, moved.map((b) => ({ claimant: b.id, was: b.was })));
    }
    return result;
  });
}

module.exports = { loadReviewFile, companiesProposed, parseCsv, capDate, plainName, nameKey };
