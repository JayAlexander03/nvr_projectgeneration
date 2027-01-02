// The search box: whatever was typed, the best answers first, each with what the map needs to go there.
//   a township or a section, a claim by its number   nothing else is looked for
//   a name                                           towns, companies, mining districts, mines, other places, claimants and claims
// A name found whole comes before one that begins that way, and that before one with a word that does; of equals, the nearest to the map.
'use strict';

const { findPlaces, stateAtEnd } = require('./find-place');
const { COVERED, findClaims } = require('./explorer');
const { TALLIES } = require('./companies/companies');
const { peek } = require('./kept');

const MOST = 20;
// Of each kind, so that a common word does not fill the list with one of them. Claims take what is left, and at least this many.
const AT_MOST = { town: 5, company: 3, district: 3, mine: 5, feature: 4, claimant: 3, claim: 3 };
const ORDER = Object.keys(AT_MOST);
// A mine recorded more than once, apart by the error of the records.
const SAME_MINE = 5; // km

const MINE_WORD = 'mines?|prospects?|deposits?|projects?|operations?';
const DISTRICT_WORD = '(?:mining )?districts?';

const POINT = 'ST_X(p.geom) AS lon, ST_Y(p.geom) AS lat, ST_Distance(p.geom::geography, ST_SetSRID(ST_MakePoint($3::float8, $4::float8), 4326)::geography) / 1000 AS km';
// 0: the whole name, 1: it begins so, 2: a word of it does. `$1`: the key asked for, only small letters, figures and spaces.
const RANK = (keys) => `CASE WHEN ${keys} LIKE '%|' || $1 || '|%' THEN 0 WHEN ${keys} LIKE '%|' || $1 || '%' THEN 1 ELSE 2 END`;
const HAS = (keys) => `${keys} LIKE '%' || $1 || '%' AND ${keys} ~ ('[| ]' || $1)`;

async function towns(db, key, state, lon, lat) {
  const { rows } = await db.query(
    `SELECT * FROM (
       SELECT x.*, row_number() OVER (PARTITION BY kind ORDER BY rank, km) AS nr FROM (
         SELECT CASE WHEN p.class = 'Populated Place' THEN 'town' ELSE 'feature' END AS kind, p.name, p.class, p.state, p.county, ${RANK('p.keys')} AS rank, ${POINT}
           FROM geo.place_name p WHERE ${HAS('p.keys')} AND ($2::text IS NULL OR p.state = $2)) x) y
      WHERE nr <= 5 ORDER BY kind, nr`,
    [key, state, lon, lat]
  );
  return rows.map(({ nr, ...r }) => r);
}

const distance = (a, b) => Math.hypot((a.lon - b.lon) * 111.2 * Math.cos((a.lat * Math.PI) / 180), (a.lat - b.lat) * 111.2);

// Mines and mining districts, first those written as asked for. 'Golden Bear mine' also finds the one recorded as Golden Bear, and the other way round.
async function mines(db, key, state, lon, lat) {
  const [, bare, word] = new RegExp('^(.{3,}?) (' + MINE_WORD + '|' + DISTRICT_WORD + ')$').exec(key) ?? [null, key, null];
  const only = word === null ? null : /district/.test(word) ? 'district' : 'mine';
  // A record that repeats another leads to that one. Its own name stands last in the keys.
  const { rows } = await db.query(
    `WITH hit AS (
       SELECT coalesce(m.duplicate_of, m.dep_id) AS dep_id, m.dep_id AS from_id,
              CASE WHEN m.keys ~ ('\\|(the )?' || $1 || '( (${MINE_WORD}|(mining )?districts?|mining|and|group))*\\|') THEN 0 WHEN m.keys LIKE '%|' || $1 || '%' THEN 1 ELSE 2 END AS rank
         FROM geo.mrds m WHERE ${HAS('m.keys')}
     ), best AS (SELECT DISTINCT ON (dep_id) * FROM hit ORDER BY dep_id, rank, from_id <> dep_id), first AS (
       SELECT * FROM (
         SELECT x.*, row_number() OVER (PARTITION BY kind ORDER BY rank, NOT is_whole, NOT is_own, far) AS nr FROM (
           SELECT b.dep_id, b.from_id, b.rank, CASE WHEN p.is_district OR (p.site_name ~* ' districts?$' AND p.site_name !~ ' - |,') THEN 'district' ELSE 'mine' END AS kind,
                  p.keys LIKE '%|' || $6 || '|' AS is_whole, p.keys ~ ('[| ]' || $1 || '[^|]*\\|$') AS is_own,
                  ((ST_X(p.geom) - $3::float8) * cosd($4::float8)) ^ 2 + (ST_Y(p.geom) - $4::float8) ^ 2 AS far
             FROM best b JOIN geo.mrds p USING (dep_id) WHERE ($2::text IS NULL OR p.state = $2)) x WHERE $5::text IS NULL OR kind = $5) y WHERE nr <= 60
     )
     SELECT f.kind, f.rank, coalesce(p.site_name, a.name) AS name, p.state, CASE WHEN NOT f.is_own AND p.site_name IS NOT NULL THEN a.name END AS also, ${POINT}
       FROM first f JOIN geo.mrds p USING (dep_id) JOIN geo.mrds h ON h.dep_id = f.from_id
            LEFT JOIN LATERAL (SELECT n AS name FROM unnest(h.other_names || h.site_name) n WHERE app.search_key(n) ~ ('(^| )' || $1) ORDER BY length(n), n LIMIT 1) a ON true
      ORDER BY f.kind, f.nr`,
    [bare, state, lon, lat, only, key]
  );
  const kept = [];
  for (const m of rows) {
    if (!kept.some((k) => k.kind === m.kind && k.name.toUpperCase() === m.name.toUpperCase() && distance(k, m) < SAME_MINE)) kept.push(m);
  }
  return kept;
}

// Companies by name, ticker or the name of a claimant linked to them, and the claimants linked to none; only a ticker for a single letter.
//   claims   the active claims that name them, as on the Companies page
//   shown    those that Recent staking draws as theirs: held by them first, in a covered state, with a place; and where these lie
async function holders(db, key) {
  const hits = (await db.query(
    `WITH named AS (
       SELECT 'c' || k.id AS staker, NULL::text AS also,
              CASE WHEN app.search_key(k.ticker) = $1 THEN 0 WHEN $1 = ANY (string_to_array(app.search_key(k.ticker), ' ')) THEN 1 ELSE 2 END AS nr,
              CASE WHEN $1 = ANY (string_to_array(app.search_key(k.ticker), ' ')) OR app.search_key(k.name) ~ ('^(the )?' || $1 || '( |$)') THEN 0
                   WHEN app.search_key(k.name) LIKE $1 || '%' THEN 1 ELSE 2 END AS rank
         FROM claims.company k WHERE $1 = ANY (string_to_array(app.search_key(k.ticker), ' ')) OR (length($1) > 1 AND app.search_key(k.name) ~ ('(^| )' || $1))
       UNION ALL
       SELECT DISTINCT CASE WHEN company_id IS NULL THEN 'n' || name_norm ELSE 'c' || company_id END, CASE WHEN company_id IS NOT NULL THEN name_norm END, 3,
              CASE WHEN app.search_key(name_norm) = $1 OR app.search_key(name_raw) = $1 THEN 0 WHEN app.search_key(name_norm) LIKE $1 || '%' THEN 1 ELSE 2 END
         FROM claims.claimant WHERE NOT is_masked AND length($1) > 2 AND (app.search_key(name_norm) ~ ('(^| )' || $1) OR app.search_key(name_raw) = $1)
     ), hit AS (SELECT DISTINCT ON (staker) * FROM named ORDER BY staker, rank, nr, also)
     SELECT h.*, array_agg(a.id) FILTER (WHERE a.id IS NOT NULL) AS ids
       FROM hit h LEFT JOIN claims.claimant a ON NOT a.is_masked AND h.staker = CASE WHEN a.company_id IS NULL THEN 'n' || a.name_norm ELSE 'c' || a.company_id END
      GROUP BY h.staker, h.also, h.nr, h.rank`,
    [key]
  )).rows;
  if (hits.length === 0) return [];
  const tallies = await peek(db, TALLIES); // kept once the Companies page was open
  const counts = new Map((tallies ? tallies.map((t) => ({ staker: t.staker, n: t.open })) : (await db.query(
    `SELECT w.staker, count(DISTINCT h.serial_number)::int AS n
       FROM unnest($1::text[], $2::int[]) AS w (staker, id) JOIN claims.claim_holder h ON h.claimant_id = w.id AND h.is_current AND h.basis IN ('source', 'inferred')
            JOIN claims.claim c ON c.serial_number = h.serial_number AND c.is_open GROUP BY 1`,
    [hits.flatMap((h) => (h.ids ?? []).map(() => h.staker)), hits.flatMap((h) => h.ids ?? [])]
  )).rows).map((r) => [r.staker, r.n]));
  const best = [];
  for (const kind of ['c', 'n']) {
    best.push(...hits.filter((h) => h.staker[0] === kind).map((h) => ({ ...h, claims: counts.get(h.staker) ?? 0 })).filter((h) => kind === 'c' || h.claims > 0)
      .sort((x, y) => x.rank - y.rank || x.nr - y.nr || y.claims - x.claims || (x.staker < y.staker ? -1 : 1)).slice(0, AT_MOST.company));
  }
  const rows = await Promise.all(best.map(async ({ staker, ids, also, rank, nr, claims }) => {
    const companyId = staker[0] === 'c' ? Number(staker.slice(1)) : null;
    const [of, it] = companyId === null ? ['o.company_id IS NULL AND o.claimant_id = ANY ($1::int[])', ids] : ['o.company_id = $1', companyId];
    const [more] = (await db.query(
      `SELECT k.name, k.ticker, e.shown, ST_XMin(e.box) AS west, ST_YMin(e.box) AS south, ST_XMax(e.box) AS east, ST_YMax(e.box) AS north
         FROM (SELECT count(*)::int AS shown, ST_Extent(g.geom) AS box
                 FROM claims.claim_owner o JOIN claims.claim c USING (serial_number)
                      CROSS JOIN LATERAL (SELECT CASE WHEN c.geom IS NULL THEN (SELECT ST_Collect(p.geom) FROM claims.claim_placement p WHERE p.serial_number = c.serial_number) ELSE c.geom END AS geom) g
                WHERE ${of} AND c.is_open AND c.geo_state = ANY (${COVERED}) AND g.geom IS NOT NULL) e
              LEFT JOIN claims.company k ON k.id = $2`,
      [it, companyId]
    )).rows;
    return { kind: companyId === null ? 'claimant' : 'company', companyId, also, rank, nr, claims, ...more, name: more.name ?? staker.slice(1) };
  }));
  rows.sort((x, y) => x.rank - y.rank || x.nr - y.nr || y.claims - x.claims);
  return rows;
}

const EXCHANGE = /^(?:NYSE(?: AMERICAN)?|NASDAQ|AMEX|TSX(?:[- ]?V)?|CSE|CNSX|ASX|LSE|AIM|OTC[A-Z]*)\s*:\s*/i;

// { township, section, quarter, part, items }: the middle three as asked for with a township. `part`: a part was named that is not drawn by itself.
async function find(db, text, lon, lat) {
  const said = String(text ?? '').trim().replace(EXCHANGE, '');
  const answer = (items, land = null) => ({ township: land !== null, section: land?.section ?? null, quarter: land?.quarter ?? null, part: land?.part ?? false, items });
  if (said === '') return answer([]);
  const keyOf = async (name) => (await db.query('SELECT app.search_key($1) AS key', [name])).rows[0].key;
  if (said.length < 2) return answer(/[a-z]/i.test(said) ? await holders(db, await keyOf(said)) : []);
  const asClaims = async (...args) => (await findClaims(db, ...args)).map((c) => ({ kind: 'claim', ...c }));
  // 'Goldfield NV' is Goldfield in Nevada; but a name can end like that itself, so both are looked for.
  const ending = stateAtEnd(said);
  const [land, claims, key, short, claimsThere] = await Promise.all([
    findPlaces(db, said, lon, lat), asClaims(said), keyOf(said), ending && keyOf(ending.name), ending ? asClaims(ending.name, ending.state) : [],
  ]);
  // A few claims are named like a township.
  if (land) return answer([...land.places.map((p) => ({ kind: 'land', ...p })), ...claims], land);
  if (claims.some((c) => c.rank < 0)) return answer(claims.filter((c) => c.rank < 0));

  const byName = (k, state) => (k.length > 2 ? Promise.all([towns(db, k, state, lon, lat), mines(db, k, state, lon, lat)]) : []);
  const byHolder = (k) => (k.length > 1 ? holders(db, k) : []);
  const [whole, held, there, heldShort] = await Promise.all([byName(key, null), byHolder(key), ending ? byName(short, ending.state) : [], ending ? byHolder(short) : []]);
  const seen = new Set();
  // Of a company or a claim the state is a guess: those with all that was typed in their name come before.
  const all = [...there.flat(), ...whole.flat(), ...held, ...claims, ...[...heldShort, ...claimsThere].map((x) => ({ ...x, rank: x.rank + 0.5 }))].filter((x) => {
    const id = [x.kind, x.serial_number ?? x.name, x.serial_number ? '' : x.companyId ?? x.lon, x.lat].join('|');
    return !seen.has(id) && seen.add(id);
  });
  // The sort keeps the order within a kind: the nearest place, the holder of most claims.
  all.sort((a, b) => a.rank - b.rank || ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  const taken = {};
  const others = all.filter((x) => x.kind !== 'claim' && (taken[x.kind] = (taken[x.kind] ?? 0) + 1) <= AT_MOST[x.kind]).slice(0, MOST - AT_MOST.claim);
  const kept = new Set([...others, ...all.filter((x) => x.kind === 'claim').slice(0, MOST - others.length)]);
  return answer(all.filter((x) => kept.has(x)));
}

module.exports = { find };
