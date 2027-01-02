// The Rules page: what every land layer counts as and why, the owner's settings over it, their preview, history and undo,
// and areas of the owner's own. The settings are laid over the land by src/land-rules.js, in the step `rules`.
'use strict';

const { inTransaction } = require('./db');
const { LOCK_KEY } = require('./sync/run');
const { isBusy } = require('./weekly-start');
const { waiting } = require('./sync/land-rules');
const { mappedStates } = require('./sync/cell-minerals');
const { openApartSql, LEAST_ACRES, isBuilt } = require('./sync/targets');
const { applyRules, liftRules, capOf, within, managerName, TYPE_KEY, SUBJECT, READ_BY_NAME, READ_CLOSED, CASE_CLOSED } = require('./land-rules');
const { RANK } = require('./ranked');
const { readFile, readAddress, outlineOf } = require('./area-source');

const refuse = (status, message) => Object.assign(new Error(message), { status });
const SETTINGS = ['closed', 'metals', 'conditional', 'open'];
const SETTING_NAMES = { closed: 'Closed', metals: 'Metals only', conditional: 'Conditional', open: 'Open' };
// Counting every section exactly would take minutes on a wide setting: from this many on, a sample speaks for the rest.
const EXACT_UP_TO = 2500;
const GROUND_UP_TO = 1500;

// Who decided it: a law, the source itself, the owner, or a doubt only the Master Title Plat settles.
const AGENCY_WHY = {
  BLM: ['law', 'Public land under the 1872 Mining Law: open to claims unless something else closes it.'],
  USFS: ['law', 'National Forest land kept from the public domain is open to claims unless something else closes it.'],
  PVT: ['source', 'Possible, not counted as likely open: the minerals may still be federal, claimed under special rules.'],
  UND: ['source', 'The map does not say who manages it, so it is not counted as open.'],
  NPS: ['law', 'National parks are closed to new claims.'], FWS: ['law', 'Wildlife refuges are closed to new claims.'],
  BIA: ['law', 'Tribal land: its minerals are leased, not claimed.'],
  ST: ['law', 'Not federal land. The state leases its own minerals.'], LG: ['law', 'Not federal land.'],
};
const KINDS = {
  wilderness: ['Wilderness areas', 'law', 'The Wilderness Act ended new claims from 1984.'],
  national_monument: ['National monuments', 'law', 'Closed by the proclamation or law that made each one.'],
  conservation_area: ['National conservation areas', 'law', 'Closed by the law that made each one.'],
  wild_scenic_river: ['Strips along wild rivers', 'law', 'Rivers classed as wild are closed within a quarter mile (16 U.S.C. 1280).'],
  acec: ['Areas of Critical Environmental Concern (ACEC)', 'yours', 'Your rule: never counted as open. The law itself closes only those with a withdrawal; elsewhere a claim needs a Plan of Operations.'],
  wilderness_study_area: ['Wilderness Study Areas', 'law', 'Open to claims, under stricter rules for work on the ground.'],
  acquired_land: ['Forest land the government bought back', 'doubt', 'Bought land is leased, not claimed. The outlines may be out of date, so it stays open with a warning.'],
  recreation_area: ['National recreation areas on forest land', 'law', 'Decided one by one, from the law of each: see Special cases.'],
  other: ['Other areas set apart by law', 'law', 'Closed by the law that made each one.'],
};
const KIND_ORDER = Object.keys(KINDS);
// Found, and left for the owner to decide: nothing is loaded for it until the owner adds it.
const UNDECIDED = [{
  key: 'nv-disposal', state: 'NV', name: 'Lincoln and White Pine County disposal land',
  why: 'Two laws withdraw the land that BLM\'s Ely plan names for sale, about 70,000 acres. The map shows that land, not the withdrawal itself, so it counts as open until you decide.',
  law: 'Public Law 108-424, section 102(g), and Public Law 109-432, section 311(h)',
  url: 'https://gis.blm.gov/arcgis/rest/services/lands/BLM_Natl_LPAD/MapServer/0', where: "ADMIN_ST='NV' AND LUPA_NM IN ('LCCRDA','WPCCRDA')",
}];

const keyOf = (c) => [c.layer, c.category, c.state, c.item];
const sameKey = (a, b) => keyOf(a).every((v, i) => v === keyOf(b)[i]);
const plain = (r) => (r ? { setting: r.setting, whole: r.whole, reason: r.reason } : null);
const sameValue = (a, b) => (a?.gone ?? false) === (b?.gone ?? false) && (a?.setting ?? null) === (b?.setting ?? null) && (a?.whole ?? false) === (b?.whole ?? false) && (a?.reason ?? null) === (b?.reason ?? null);

async function current(db, key) {
  const rule = (await db.query('SELECT setting, whole, reason FROM app.land_rule WHERE (layer, category, state, item) = ($1, $2, $3, $4)', keyOf(key))).rows[0];
  if (rule) return plain(rule);
  if (key.layer !== 'area') return null;
  return (await db.query('SELECT 1 FROM app.land_area WHERE id::text = $1 AND removed_at IS NOT NULL', [key.category])).rowCount > 0 ? { gone: true } : null;
}

// Sets one subject to `value`: a setting, null to follow the wider one, or { gone } for an own area taken off the page.
async function put(db, key, value) {
  if (key.layer === 'area') await db.query('UPDATE app.land_area SET removed_at = CASE WHEN $2 THEN now() END WHERE id::text = $1', [key.category, Boolean(value?.gone)]);
  if (!value || value.gone) return void (await db.query('DELETE FROM app.land_rule WHERE (layer, category, state, item) = ($1, $2, $3, $4)', keyOf(key)));
  await db.query(
    `INSERT INTO app.land_rule (layer, category, state, item, setting, whole, reason) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (layer, category, state, item) DO UPDATE SET setting = EXCLUDED.setting, whole = EXCLUDED.whole, reason = EXCLUDED.reason, changed_at = now()`,
    [...keyOf(key), value.setting, value.whole, value.reason]
  );
}

const typeName = (category, name) => (category.includes(':*')
  ? { 'BLM:*Pending': 'Applications not decided yet (BLM)', 'BLM:*Status Record': 'Historic status records (BLM)', 'USFS:*Expired': 'Withdrawals past their end date (Forest Service)' }[category]
  : name ? name + (category.startsWith('USFS') ? ' (Forest Service)' : '') : null) ?? category;

async function labelOf(db, c) {
  let label;
  if (c.item !== '') {
    label = c.layer === 'withdrawal'
      ? ((await db.query('SELECT coalesce(r.title, w.case_name) AS name FROM land.withdrawal w LEFT JOIN land.withdrawal_case_rule r USING (agency, case_number) WHERE w.case_number = $1', [c.item])).rows[0]?.name ?? 'Withdrawal') + ' (' + c.item + ')'
      : c.item;
  } else if (c.layer === 'surface') label = managerName(c.category);
  else if (c.layer === 'designation') label = KINDS[c.category]?.[0] ?? c.category;
  else if (c.layer === 'area') label = (await db.query('SELECT name FROM app.land_area WHERE id::text = $1', [c.category])).rows[0]?.name ?? 'Area ' + c.category;
  else label = typeName(c.category, (await db.query("SELECT product_name FROM land.withdrawal_rule WHERE agency || ':' || product_code = $1 ORDER BY disposition = '*' DESC LIMIT 1", [c.category])).rows[0]?.product_name);
  return label + (c.state === '' ? '' : ', ' + (await db.query('SELECT name FROM land.state WHERE code = $1', [c.state])).rows[0].name);
}

const gridStates = async (db) => (await db.query('SELECT DISTINCT t.state AS code, s.name FROM land.township t JOIN land.state s ON s.code = t.state ORDER BY 2')).rows;

// Checks what the page sent, and that nothing closed for good is opened. Returns the changes with their label.
async function check(db, body) {
  const list = body?.changes;
  if (!Array.isArray(list) || list.length === 0) throw refuse(400, 'Nothing was changed.');
  if (list.length > 200) throw refuse(400, 'Change at most 200 settings at once.');
  const text = (v, most, what) => {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' || v.length > most || v.includes('\0')) throw refuse(400, what + ' is too long or cannot be read.');
    return v.trim() === '' ? '' : v;
  };
  const states = (await gridStates(db)).map((s) => s.code);
  const changes = [];
  for (const raw of list) {
    const c = { layer: raw?.layer, category: text(raw?.category, 100, 'The category'), state: text(raw?.state, 2, 'The state'), item: text(raw?.item, 300, 'The name') };
    const setting = raw?.setting ?? null;
    if (!['surface', 'designation', 'withdrawal', 'area'].includes(c.layer) || (setting !== null && !SETTINGS.includes(setting))) throw refuse(400, 'That setting is not known.');
    if (c.state !== '' && !states.includes(c.state)) throw refuse(400, 'That state is not covered.');
    if (['surface', 'area'].includes(c.layer) && c.item !== '') throw refuse(400, 'That setting is not known.');
    if (c.layer === 'withdrawal' && !/^(BLM|USFS):/.test(c.category)) throw refuse(400, 'That kind of withdrawal is not known.');
    // A single case goes by its number, whatever its type is or becomes.
    if (c.layer === 'withdrawal' && c.item !== '') c.category = c.category.split(':')[0] + ':case';
    if (c.layer === 'area' && c.state !== '') throw refuse(400, 'An area of your own has one setting.');
    const exists = {
      surface: ['SELECT 1 FROM land.surface WHERE agency_code = $1 LIMIT 1', [c.category]],
      designation: ["SELECT 1 FROM land.designation WHERE kind = $1 AND ($2 = '' OR name = $2) AND NOT made_by_rule LIMIT 1", [c.category, c.item]],
      withdrawal: [`SELECT 1 FROM land.withdrawal w WHERE ${SUBJECT.withdrawal} LIMIT 1`, [c.category, c.state, c.item]],
      area: ['SELECT 1 FROM app.land_area WHERE id::text = $1 AND removed_at IS NULL', [c.category]],
    }[c.layer];
    if (c.layer === 'designation' && !Object.hasOwn(KINDS, c.category)) throw refuse(400, 'That kind of area is not known.');
    // Taking a setting off must work even when the source has dropped what it was about.
    if ((setting !== null || c.layer === 'area') && (await db.query(...exists)).rowCount === 0) throw refuse(404, 'What this setting is about is no longer in the data: ' + (c.item || c.category) + '.');
    if (setting !== null) {
      if (setting === 'metals' && c.layer !== 'withdrawal') throw refuse(400, 'Only a withdrawal can be open to metals alone.');
      const [most, why] = await capFor(db, c);
      if (!within(setting, [most])) throw refuse(400, (await labelOf(db, c)) + ' cannot be set to ' + SETTING_NAMES[setting] + '. ' + (why ?? ''));
    }
    const value = setting === null ? null : { setting, whole: raw.whole === true && c.item !== '' && ['open', 'conditional'].includes(setting), reason: text(raw.reason, 500, 'The reason') || null };
    if (changes.some((x) => sameKey(x, c))) throw refuse(400, 'The same setting was sent twice.');
    changes.push({ ...c, value, label: await labelOf(db, c) });
  }
  return changes;
}

const LAW_READ = ['conditional', 'A law that was read by name closes it: at most Conditional, if you doubt that reading.'];
async function capFor(db, { layer, category, item }) {
  if (layer === 'withdrawal' && item !== '') {
    const w = (await db.query(`SELECT ${TYPE_KEY('w')} AS type, ${CASE_CLOSED} AS shut FROM land.withdrawal w WHERE w.agency = split_part($1, ':', 1) AND w.case_number = $2`, [category, item])).rows[0];
    const cap = capOf(layer, w?.type ?? category);
    return w?.shut && cap[0] === 'open' ? LAW_READ : cap;
  }
  const cap = capOf(layer, category);
  if (layer !== 'designation' || item === '' || cap[0] === 'closed') return cap;
  const shut = await db.query(`SELECT 1 FROM land.designation d WHERE d.kind = $1 AND d.name = $2 AND ${READ_CLOSED} LIMIT 1`, [category, item]);
  return shut.rowCount > 0 ? LAW_READ : category === 'other' ? ['open'] : cap;
}

// The shapes a setting is about, as SQL and its parameters.
const shapesOf = (c) => (c.layer === 'area' ? ['SELECT geom FROM app.land_area WHERE id::text = $1', [c.category]]
  : [`SELECT coalesce(${{ surface: 'f', designation: 'd', withdrawal: 'w' }[c.layer]}.geom_full, ${{ surface: 'f', designation: 'd', withdrawal: 'w' }[c.layer]}.geom) AS geom FROM land.${c.layer} ${{ surface: 'f', designation: 'd', withdrawal: 'w' }[c.layer]} WHERE ${SUBJECT[c.layer]}`,
    [c.category, c.state, c.item]]);

// The states whose open ground a change can move.
async function statesOf(db, changes) {
  const all = (await gridStates(db)).map((s) => s.code);
  const found = new Set();
  for (const c of changes) {
    if (c.layer !== 'area' && c.state === '' && c.item === '' && c.layer === 'surface') { for (const s of all) found.add(s); continue; }
    const [sql, args] = shapesOf(c);
    const n = args.length;
    const { rows } = await db.query(
      `WITH shapes AS MATERIALIZED (SELECT geom FROM (${sql}) x WHERE geom IS NOT NULL)
       SELECT code FROM land.state s WHERE code = ANY ($${n + 1}) AND EXISTS (SELECT 1 FROM shapes WHERE shapes.geom && s.geom AND ST_Intersects(shapes.geom, s.geom))`, [...args, all]);
    for (const r of rows) found.add(r.code);
  }
  // Cells go by the state they are named for, which here and there lies across the line.
  for (const c of changes) {
    if (found.size === all.length) break;
    const [sql, args] = shapesOf(c);
    const { rows } = await db.query(
      `WITH shapes AS MATERIALIZED (SELECT ST_Subdivide(geom, 256) AS geom FROM (${sql}) x WHERE geom IS NOT NULL)
       SELECT DISTINCT t.state AS code FROM shapes JOIN land.township t ON ST_Intersects(t.geom, shapes.geom)`, args);
    for (const r of rows) found.add(r.code);
  }
  return [...found].sort();
}

function createRules(pool, { sync, arcgis }) {
  // One connection of its own for work in a transaction.
  async function alone(work) {
    if (pool.totalCount === undefined) return work(pool); // a single connection already
    const db = await pool.connect();
    try {
      return await work(db);
    } finally {
      db.release();
    }
  }

  async function mustBeFree(db) {
    if (sync.running || (await isBusy(db))) throw refuse(409, 'A sync is running. Try again when it has finished: Data health shows it.');
  }

  async function list() {
    const q = async (sql, args) => (await pool.query(sql, args)).rows;
    const [sizes, rules, areas, types, cases, laws, states, state, batches, named] = [
      await q('SELECT * FROM app.land_rule_size'),
      await q('SELECT layer, category, state, item, setting, whole, reason, changed_at AS "changedAt" FROM app.land_rule ORDER BY id'),
      await q(`SELECT a.id, a.name, a.level, a.state, a.law, a.origin, a.layer_where AS "where", a.acres, a.added_at AS "addedAt", ST_X(p) AS lon, ST_Y(p) AS lat
                 FROM app.land_area a, ST_PointOnSurface(a.geom) p WHERE a.removed_at IS NULL ORDER BY a.name, a.id`),
      await q(`SELECT agency || ':' || CASE WHEN product_code = '*' THEN '*' || disposition ELSE product_code END AS category, bool_or(reviewed) AS reviewed,
                      (array_agg(product_name ORDER BY disposition = '*' DESC))[1] AS name, (array_agg(note ORDER BY disposition = '*' DESC))[1] AS note
                 FROM land.withdrawal_rule WHERE disposition = '*' OR product_code = '*' GROUP BY 1`),
      await q(`SELECT DISTINCT ON (r.case_number) r.case_number AS item, r.title, r.level, r.state, r.reviewed, r.note, r.plat_note, r.agency, r.effect <> 'open' AS shut, ${TYPE_KEY('w')} AS category
                 FROM land.withdrawal_case_rule r JOIN land.withdrawal w ON w.agency = r.agency AND w.case_number = r.case_number AND w.is_current`),
      await q('SELECT title, law, note, reviewed FROM land.area_law'),
      await gridStates(pool),
      await waiting(pool),
      await q('SELECT id, at, note, undoes, EXISTS (SELECT 1 FROM app.land_rule_batch u WHERE u.undoes = b.id) AS undone FROM app.land_rule_batch b ORDER BY id DESC LIMIT 30'),
      await q('SELECT DISTINCT name, law FROM land.designation WHERE source_code = ANY ($1)', [READ_BY_NAME]),
    ];
    const changes = await q('SELECT batch_id, label, before, after FROM app.land_rule_change WHERE batch_id = ANY ($1) ORDER BY label', [batches.map((b) => b.id)]);
    const at = (s) => ({ n: s.n, acres: s.acres, lon: s.lon, lat: s.lat, reading: readingOf(s) });
    const categories = sizes.filter((s) => s.item === '').map((s) => {
      const [most, lock] = capOf(s.layer, s.category);
      const base = { layer: s.layer, category: s.category, ...at(s), most, lock };
      if (s.layer === 'surface') {
        const [basis, why] = AGENCY_WHY[s.category] ?? (most === 'closed' ? ['law', lock] : ['source', 'Set aside for the work of this agency, so it is not counted as open. No law was read for each place.']);
        return { ...base, n: null, label: managerName(s.category), basis, why };
      }
      if (s.layer === 'designation') {
        const [label, basis, why] = KINDS[s.category] ?? [s.category, 'source', ''];
        return { ...base, label, basis, why, decided: basis === 'yours' };
      }
      const t = types.find((x) => x.category === s.category);
      return { ...base, label: typeName(s.category, t?.name), basis: t?.reviewed ? 'yours' : 'draft', decided: Boolean(t?.reviewed), why: t?.note ?? (s.category.startsWith('BLM:') ? 'BLM\'s own entry for each case decides; where it has none, it counts as closed.' : 'Counts as closed until its orders are read.'), perCase: true };
    });
    // `decided`: settled by the owner before this page or in answer to the app. A doubt can be: open with a warning, by the owner's word.
    const special = [
      ...sizes.filter((s) => s.layer === 'designation' && s.item !== '').map((s) => {
        const law = named.find((x) => x.name === s.item)?.law;
        const read = laws.find((x) => x.title === s.item);
        const cap = capOf('designation', s.category);
        const [most, lock] = cap[0] === 'closed' ? cap : s.closed > 0 ? LAW_READ : ['open'];
        return { layer: 'designation', category: s.category, item: s.item, level: 'special', ...at(s), most, lock, label: s.item, basis: s.conditional > 0 ? 'doubt' : 'law', why: [law, read?.note].filter(Boolean).join('. ') || 'Read from the law that made it.' };
      }),
      // An area whose law closes nothing is not stored as an area at all; it is listed so that the decision can be seen.
      ...cases.map((c) => {
        const s = sizes.find((x) => x.layer === 'withdrawal' && x.item === c.item);
        const cap = capOf('withdrawal', c.category);
        const [most, lock] = c.shut && cap[0] === 'open' ? LAW_READ : cap;
        return { layer: 'withdrawal', category: c.agency + ':case', item: c.item, level: c.level, state: c.state, ...(s ? at(s) : { reading: null }), most, lock, label: c.title ?? c.item, basis: c.plat_note ? 'doubt' : c.reviewed ? 'yours' : 'law', decided: c.reviewed, why: c.plat_note ?? c.note };
      }),
    ];
    return {
      categories: categories.sort((a, b) => a.layer.localeCompare(b.layer) || (a.layer === 'designation' ? KIND_ORDER.indexOf(a.category) - KIND_ORDER.indexOf(b.category) : b.acres - a.acres)),
      special, areas, states, measured: sizes.length > 0,
      rules: await Promise.all(rules.map(async (r) => { const [most, lock] = await capFor(pool, r); return { ...r, most, lock, label: await labelOf(pool, r) }; })),
      undecided: UNDECIDED.filter((u) => !areas.some((a) => a.origin === u.url && a.where === u.where)),
      waiting: { ...state, running: sync.running || (await isBusy(pool)) },
      history: batches.map((b) => ({ ...b, changes: changes.filter((c) => c.batch_id === b.id).map(({ label, before, after }) => ({ label, before, after })) })),
    };
  }

  // Named areas and single cases, for a setting on just one.
  async function find(q) {
    const words = typeof q === 'string' ? q.trim() : '';
    if (words.length < 3 || words.length > 100 || words.includes('\0')) return [];
    const like = '%' + words.replace(/[\\%_]/g, '\\$&') + '%';
    const { rows } = await pool.query(
      `(WITH named AS MATERIALIZED (
          SELECT d.kind, d.name, coalesce((SELECT s.code FROM land.state s WHERE ST_Intersects(s.geom, ST_PointOnSurface(coalesce(d.geom_full, d.geom))) LIMIT 1), '') AS state
            FROM land.designation d WHERE d.name IN (SELECT DISTINCT x.name FROM land.designation x WHERE x.name ILIKE $1 AND NOT x.made_by_rule ORDER BY 1 LIMIT 25) AND NOT d.made_by_rule)
        SELECT 'designation' AS layer, kind AS category, name AS item, name AS label, NULL AS type, array_remove(array_agg(DISTINCT state ORDER BY state), '') AS states FROM named GROUP BY kind, name ORDER BY name)
       UNION ALL
       (SELECT 'withdrawal', w.agency || ':case', w.case_number, coalesce(w.case_name, 'Withdrawal') || ' (' || w.case_number || ')', r.product_name, '{}' FROM land.withdrawal w
          LEFT JOIN land.withdrawal_rule r ON r.agency = w.agency AND r.product_code = w.product_code AND r.disposition = '*'
         WHERE w.is_current AND w.geom IS NOT NULL AND (w.case_name ILIKE $1 OR w.case_number ILIKE $1) ORDER BY w.case_name, w.case_number LIMIT 25)`, [like]);
    const names = new Map((await pool.query('SELECT code, name FROM land.state')).rows.map((s) => [s.code, s.name]));
    // One name can stand for areas in several states that have nothing to do with each other: each can be chosen alone.
    const each = rows.flatMap((r) => (r.states.length < 2 ? [{ ...r, state: '' }]
      : [...r.states.map((state) => ({ ...r, state, label: r.label + ', ' + names.get(state) })), { ...r, state: '', label: r.label + ', in all ' + r.states.length + ' states' }]));
    return Promise.all(each.map(async (r) => {
      const [most, lock] = await capFor(pool, r);
      return { layer: r.layer, category: r.category, state: r.state, item: r.item, label: r.label, kind: r.layer === 'designation' ? KINDS[r.category]?.[0] : r.type ?? 'Withdrawal', most, lock };
    }));
  }

  // What the changes would do to the ground, worked out for real and then taken back.
  async function preview(body) {
    return alone(async (db) => {
      await mustBeFree(db);
      if (!(await isBuilt(db))) throw refuse(409, 'The ground is not ranked yet, so there is nothing to compare with. Run a sync from Data health first.');
      if ((await waiting(db)).waits) throw refuse(409, 'The last change is still being worked out. Try again when it is done.');
      await db.query('BEGIN');
      try {
        // A sync waits meanwhile.
        if (!(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) throw refuse(409, 'A sync has just started. Try again when it has finished.');
        await db.query("SET LOCAL statement_timeout = '120s'");
        const changes = await check(db, body);
        const states = await statesOf(db, changes);
        for (const c of changes) await put(db, c, c.value);
        await db.query('CREATE TEMP TABLE rule_changed (geom geometry) ON COMMIT DROP');
        for (const c of changes) {
          const [sql, args] = shapesOf(c);
          await db.query(`INSERT INTO pg_temp.rule_changed SELECT ${c.layer === 'surface' ? 'geom' : 'ST_Subdivide(geom, 256)'} FROM (${sql}) x WHERE geom IS NOT NULL`, args);
        }
        await db.query('CREATE INDEX ON pg_temp.rule_changed USING gist (geom)');
        await db.query('ANALYZE pg_temp.rule_changed');
        await liftRules(db);
        await applyRules(db);
        return { states, ...(await measureChange(db)) };
      } finally {
        await db.query('ROLLBACK').catch(() => {});
      }
    });
  }

  async function save(body) {
    const note = typeof body?.note === 'string' && body.note.length <= 500 ? body.note.trim() || null : null;
    return alone(async (db) => {
      await mustBeFree(db);
      return store(db, async () => check(db, body), { note });
    });
  }

  // Saves the changes with their history and has the land and the ranked ground follow.
  async function store(db, read, { note = null, undoes = null }) {
    const done = await inTransaction(db, async () => {
      if (!(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) throw refuse(409, 'A sync has just started. Try again when it has finished.');
      const changes = [];
      for (const c of await read()) {
        const before = await current(db, c);
        if (!sameValue(before, c.value)) changes.push({ ...c, before });
      }
      if (changes.length === 0) throw refuse(400, 'Nothing was changed: these settings are in force already.');
      const states = await statesOf(db, changes.filter((c) => c.before?.setting !== c.value?.setting || Boolean(c.before?.whole) !== Boolean(c.value?.whole)));
      const batch = (await db.query('INSERT INTO app.land_rule_batch (note, undoes) VALUES ($1, $2) RETURNING id', [note, undoes])).rows[0].id;
      for (const c of changes) {
        await put(db, c, c.value);
        await db.query('INSERT INTO app.land_rule_change VALUES ($1, $2, $3, $4, $5, $6, $7, $8)', [batch, ...keyOf(c), c.label, c.before, c.value]);
      }
      await follow(db, states);
      return { batch, states };
    });
    sync.start(['rules', 'candidates']);
    return done;
  }

  async function follow(db, states) {
    const mapped = await mappedStates(db);
    await db.query(
      `UPDATE app.land_rule_state SET revision = revision + 1, land_states = ARRAY(SELECT DISTINCT s FROM unnest(land_states || $1::text[]) s ORDER BY 1),
            mineral_states = ARRAY(SELECT DISTINCT s FROM unnest(mineral_states || $2::text[]) s ORDER BY 1)`,
      [states, states.filter((s) => mapped.includes(s))]
    );
  }

  const known = (id) => { if (!Number.isInteger(id)) throw refuse(404, 'There is no such number.'); };

  async function undo(id) {
    known(id);
    return alone(async (db) => {
      await mustBeFree(db);
      return store(db, async () => {
        const batch = (await db.query('SELECT id FROM app.land_rule_batch WHERE id = $1', [id])).rows[0];
        if (!batch) throw refuse(404, 'That change is not in the history.');
        const { rows } = await db.query('SELECT layer, category, state, item, label, before, after FROM app.land_rule_change WHERE batch_id = $1', [id]);
        for (const c of rows) if (!sameValue(await current(db, c), c.after)) throw refuse(409, c.label + ' was changed again since. Undo the later change first.');
        return rows.map(({ before, after, ...c }) => ({ ...c, value: before }));
      }, { undoes: id });
    });
  }

  // -------------------------------------------------------- own areas

  const line = (v, most, what, needed = false) => {
    const t = typeof v === 'string' ? v.trim() : '';
    if ((needed && t === '') || t.length > most || t.includes('\0')) throw refuse(400, t === '' ? 'Give ' + what + '.' : 'Shorten ' + what + ' to ' + most + ' characters.');
    return t || null;
  };

  async function outline(read) {
    return alone((db) => inTransaction(db, async () => {
      await db.query("SET LOCAL statement_timeout = '60s'");
      return outlineOf(db, read);
    }));
  }

  // Stored without a setting, so nothing counts differently until one is chosen and applied.
  async function addArea(about, read) {
    const name = line(about.name, 200, 'the area a name', true);
    const law = line(about.law, 500, 'the law or reason');
    const level = about.level === 'state' ? 'state' : 'special';
    const given = await read();
    const found = await outline(given);
    if (level === 'state' && !found.states.includes(about.state)) throw refuse(400, 'It does not lie in the state you chose. It lies in ' + found.states.join(', ') + '.');
    const { rows } = await pool.query(
      `INSERT INTO app.land_area (name, level, state, law, origin, layer_where, acres, geom) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [name, level, level === 'state' ? about.state : null, law, given.url ?? line(about.file, 300, 'the file name', true), given.where ?? null, found.acres, found.geom]
    );
    return { id: rows[0].id, name, acres: found.acres, states: found.states };
  }
  const addFile = (about, bytes) => addArea(about, async () => {
    if (!Buffer.isBuffer(bytes) || bytes.length === 0) throw refuse(400, 'The file is empty.');
    return readFile(String(about.file ?? ''), bytes);
  });
  const addAddress = (body) => addArea(body ?? {}, () => readAddress(arcgis, body?.url, line(body?.where, 1000, 'the condition')));

  // Reads the address again: its outline may have changed since.
  async function readAgain(id) {
    known(id);
    const area = (await pool.query("SELECT id, origin, layer_where FROM app.land_area WHERE id = $1 AND removed_at IS NULL AND origin LIKE 'https://%'", [id])).rows[0];
    if (!area) throw refuse(404, 'That area did not come from a map address, or is gone.');
    await mustBeFree(pool);
    const found = await outline(await readAddress(arcgis, area.origin, area.layer_where));
    const changed = await alone(async (db) => inTransaction(db, async () => {
      if (!(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) throw refuse(409, 'A sync has just started. Try again when it has finished.');
      const key = [{ layer: 'area', category: String(id), state: '', item: '' }];
      if ((await db.query('SELECT ST_Equals(geom, $2) AS same FROM app.land_area WHERE id = $1', [id, found.geom])).rows[0].same) return false;
      const before = await statesOf(db, key);
      await db.query('UPDATE app.land_area SET geom = $2, acres = $3, added_at = now() WHERE id = $1', [id, found.geom, found.acres]);
      if ((await current(db, key[0]))?.setting) await follow(db, [...new Set([...before, ...(await statesOf(db, key))])]);
      return true;
    }));
    if (changed) sync.start(['rules', 'candidates']);
    return { changed, acres: found.acres };
  }

  async function removeArea(id) {
    known(id);
    return alone(async (db) => {
      await mustBeFree(db);
      return store(db, async () => {
        const area = (await db.query('SELECT name FROM app.land_area WHERE id = $1 AND removed_at IS NULL', [id])).rows[0];
        if (!area) throw refuse(404, 'That area is gone already.');
        return [{ layer: 'area', category: String(id), state: '', item: '', label: area.name, value: { gone: true } }];
      }, {});
    });
  }

  return { list, find, preview, save, undo, addFile, addAddress, readAgain, removeArea };
}

const readingOf = (s) => {
  const kinds = ['closed', 'metals', 'conditional', 'open'].filter((k) => s[k] > 0);
  return kinds.length === 1 ? kinds[0] : { closed: s.closed, metals: s.metals, conditional: s.conditional, open: s.open };
};

// Compares the open ground as it is ranked now with the same worked out anew, by the same rule, under the settings now laid over the land.
async function measureChange(db) {
  const touches = 'EXISTS (SELECT 1 FROM pg_temp.rule_changed c WHERE ST_Intersects(c.geom, s.geom)) AND s.section_id NOT IN (SELECT cut_from FROM app.section_square)';
  const pick = 'mod(hashtext(s.section_id) & 2147483647, 100000) < $1'; // the same sections at every preview
  const all = async (rate) => (await db.query(`SELECT s.section_id AS id FROM app.ranked_section s WHERE ${pick} AND ${touches}`, [rate])).rows.map((r) => r.id);
  const good = async (rate) => (await db.query(
    `SELECT s.section_id AS id FROM app.ranked_section s WHERE s.section_id IN (SELECT e.section_id FROM app.section_evidence e JOIN app.commodity_shown k ON k.code = e.commodity_code AND k.holding IN ('claim', 'depends') WHERE ${RANK('e.facts')} >= 1)
        AND ${pick} AND ${touches}`, [rate])).rows.map((r) => r.id);
  // How many are touched, from one in a hundred, tells how many of them can be looked at.
  const choose = async (ask, most) => {
    let rate = 100000;
    const some = (await ask(1000)).length * 100;
    if (some > most * 4) rate = Math.max(1, Math.round((100000 * most) / some));
    let ids = await ask(rate);
    if (rate === 100000 && ids.length > most * 1.2) { rate = Math.round((100000 * most) / ids.length); ids = await ask(rate); }
    return { ids, scale: 100000 / rate };
  };
  const wide = await choose(all, EXACT_UP_TO);
  const ground = await choose(good, GROUND_UP_TO);
  const ids = [...new Set([...wide.ids, ...ground.ids])];
  if (ids.length === 0) return { sections: 0, exact: true, acres: { metal: { gained: 0, lost: 0 }, nonMetal: { gained: 0, lost: 0 } }, ground: [] };
  await db.query('SET LOCAL jit = off'); // it costs more than it saves here
  await db.query(`CREATE TEMP TABLE rule_after ON COMMIT DROP AS SELECT x.id, sum(x.metal) AS metal, sum(x.nonmetal) AS nonmetal FROM (${openApartSql}) AS x (id, part, state, metal, nonmetal) GROUP BY x.id`, ['', ids]);
  await db.query(
    `CREATE TEMP TABLE rule_both ON COMMIT DROP AS
     SELECT i.id, coalesce(a.metal, 0) AS metal_now, coalesce(a.nonmetal, 0) AS nonmetal_now, coalesce(b.metal, 0) AS metal_was, coalesce(b.nonmetal, 0) AS nonmetal_was
       FROM unnest($1::text[]) AS i (id) LEFT JOIN pg_temp.rule_after a USING (id)
       LEFT JOIN (SELECT section_id AS id, sum(acres) AS metal, sum(acres_nm) AS nonmetal FROM app.section_open WHERE section_id = ANY ($1) GROUP BY 1) b USING (id)`, [ids]);
  const acres = (await db.query(
    `SELECT ${['metal', 'nonmetal'].map((k) => `coalesce(sum(greatest(0, ${k}_now - ${k}_was)), 0) AS ${k}_gained, coalesce(sum(greatest(0, ${k}_was - ${k}_now)), 0) AS ${k}_lost`).join(', ')}
       FROM pg_temp.rule_both WHERE id = ANY ($1)`, [wide.ids])).rows[0];
  // A section is ranked for whatever open ground it has; less than the least piece kept is none.
  const { rows } = await db.query(
    `SELECT c.code, c.name, count(*) FILTER (WHERE now >= $2 AND NOT was >= $2)::int AS gained, count(*) FILTER (WHERE was >= $2 AND NOT now >= $2)::int AS lost
       FROM (SELECT c.code, c.name, c.priority, CASE WHEN c.is_metal THEN b.metal_now ELSE b.nonmetal_now END AS now, CASE WHEN c.is_metal THEN b.metal_was ELSE b.nonmetal_was END AS was
               FROM app.commodity c JOIN app.mineral n ON n.code = c.code AND n.holding IN ('claim', 'depends')
               JOIN app.section_evidence e ON e.commodity_code = c.code AND e.section_id = ANY ($1) AND ${RANK('e.facts')} >= 1
               JOIN pg_temp.rule_both b ON b.id = e.section_id) c
      GROUP BY c.code, c.name, c.priority ORDER BY c.priority`, [ground.ids, LEAST_ACRES]);
  const up = (n, by) => Math.round(Number(n) * by);
  return {
    sections: Math.round(wide.ids.length * wide.scale), exact: wide.scale === 1 && ground.scale === 1,
    acres: { metal: { gained: up(acres.metal_gained, wide.scale), lost: up(acres.metal_lost, wide.scale) }, nonMetal: { gained: up(acres.nonmetal_gained, wide.scale), lost: up(acres.nonmetal_lost, wide.scale) } },
    ground: rows.map((r) => ({ code: r.code, name: r.name, gained: up(r.gained, ground.scale), lost: up(r.lost, ground.scale) })),
  };
}

module.exports = { createRules, labelOf };
