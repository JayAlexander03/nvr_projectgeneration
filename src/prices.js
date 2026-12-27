// Which price series of the USGS stand for which mineral, the one to show first in front. Information only: no score reads this.
'use strict';

const { readToken } = require('./bcentral');
const { today } = require('./sync/run');

// Per mineral of app.mineral: the chapter, what the series says, how the page names it, and a fuller unit in place of the USGS's (from).
// The words are matched, not whole titles, since the USGS edits them from year to year.
const S = (chapter, series, label, unit, from) => ({ chapter, series, label, unit, from });
const PGM = (name) => S(/^PLATINUM-GROUP/, new RegExp('ounce: ' + name), name);
const RE = (name, oxide = name + ' oxide') => S(/^RARE EARTHS/, new RegExp(': ' + name + '\\b.*oxide', 'i'), oxide);
const SERIES = {
  au: [S(/^GOLD$/, /troy ounce/, 'Gold')],
  ag: [S(/^SILVER$/, /bullion/, 'Bullion')],
  cu: [S(/^COPPER$/, /U\.S\. producer/, 'U.S. producer, cathode'), S(/^COPPER$/, /COMEX, high/, 'COMEX'), S(/^COPPER$/, /London/, 'London Metal Exchange')],
  ree: [S(/^RARE EARTHS$/, /Neodymium-praseodymium/, 'Neodymium-praseodymium oxide'), RE('Dysprosium'), RE('Terbium'), RE('Lanthanum'), RE('Cerium'), S(/^YTTRIUM$/, /Y2O3/, 'Yttrium oxide')],
  f: [S(/^FLUORSPAR$/, /Acid grade/, 'Acid grade, imported'), S(/^FLUORSPAR$/, /Metallurgical/, 'Metallurgical grade, imported')],
  al: [S(/^ALUMINUM$/, /ingot/, 'Ingot, U.S. market')],
  sb: [S(/^ANTIMONY$/, /metal/, 'Metal')],
  as: [S(/^ARSENIC$/, /metal/, 'Metal')],
  asb: [S(/^ASBESTOS$/, /imports/, 'Imported')],
  ba: [S(/^BARITE$/, /ground/, 'Ground')],
  bentonite: [S(/^CLAYS$/, /Bentonite/, 'Bentonite')],
  be: [S(/^BERYLLIUM$/, /of contained beryllium/, 'In beryllium-copper alloy', 'dollars per kilogram of beryllium', 'dollars per kilogram')],
  bi: [S(/^BISMUTH$/, /average/, 'Metal')],
  b: [S(/^BORON$/, /imports/, 'Imported')],
  cd: [S(/^CADMIUM$/, /metal/, 'Metal')],
  cs: [S(/^CESIUM$/, /^1.gram ampoules of 99\.8/, 'Metal, laboratory lots')],
  cr: [S(/^CHROMIUM$/, /Chromite ore/, 'Chromite ore'), S(/^CHROMIUM$/, /Ferrochromium \(chromium content/, 'Ferrochromium', 'dollars per pound of chromium', 'dollars per pound'), S(/^CHROMIUM$/, /Chromium metal/, 'Metal')],
  clay: [S(/^CLAYS$/, /Common clay/, 'Common clay'), S(/^CLAYS$/, /Ball clay/, 'Ball clay'), S(/^CLAYS$/, /Fire clay/, 'Fire clay')],
  co: [S(/^COBALT$/, /U\.S\. spot/, 'U.S. spot, cathode'), S(/^COBALT$/, /London/, 'London Metal Exchange')],
  stone: [S(/^STONE \(CRUSHED\)$/, /average/, 'Crushed stone')],
  diatomite: [S(/^DIATOMITE$/, /plant/, 'At the plant')],
  feldspar: [S(/^FELDSPAR/, /Feldspar only/, 'Feldspar')],
  ga: [S(/^GALLIUM$/, /imports/, 'Imported')],
  garnet: [S(/^GARNET/, /import/, 'Industrial, imported')],
  ge: [S(/^GERMANIUM$/, /Germanium metal/, 'Metal'), S(/^GERMANIUM$/, /dioxide/, 'Germanium dioxide')],
  graphite: [S(/^GRAPHITE/, /Flake/, 'Flake, imported'), S(/^GRAPHITE/, /Lump/, 'Lump and chip, imported'), S(/^GRAPHITE/, /Amorphous/, 'Amorphous, imported')],
  gypsum: [S(/^GYPSUM$/, /Crude/, 'Crude, at the mine'), S(/^GYPSUM$/, /Calcined/, 'Calcined, at the plant')],
  hf: [S(/^ZIRCONIUM AND HAFNIUM$/, /Hafnium, unwrought/, 'Metal, unwrought')],
  in: [S(/^INDIUM$/, /U\.S\. warehouse/, 'U.S. warehouse'), S(/^INDIUM$/, /Rotterdam/, 'Rotterdam')],
  fe: [S(/^IRON ORE$/, /mines/, 'Ore, as mines report it')],
  kaolin: [S(/^CLAYS$/, /Kaolin/, 'Kaolin')],
  kyanite: [S(/^KYANITE/, /exports/, 'Exported')],
  pb: [S(/^LEAD$/, /North American/, 'North America')],
  li: [S(/^LITHIUM$/, /battery-grade lithium carbonate/, 'Battery-grade lithium carbonate')],
  magnesite: [S(/^MAGNESIUM METAL$/, /U\.S\. spot/, 'Magnesium metal, U.S. spot')],
  mn: [S(/^MANGANESE$/, /China.*metric ton unit/, 'Ore, delivered to China', 'dollars per 10 kilograms of manganese', 'dollars per metric ton')],
  hg: [S(/^MERCURY$/, /imports/, 'Imported')],
  mica: [S(/^MICA/, /Scrap and flake/, 'Scrap and flake'), S(/^MICA/, /Ground: Dry/, 'Ground, dry')],
  mo: [S(/^MOLYBDENUM$/, /average/, 'Molybdic oxide, U.S.', 'dollars per kilogram of molybdenum', 'dollars per kilogram')],
  ni: [S(/^NICKEL$/, /Dollars per pound/, 'London Metal Exchange')],
  nb: [S(/^NIOBIUM/, /ferroniobium/, 'Ferroniobium')],
  perlite: [S(/^PERLITE$/, /mine/, 'At the mine')],
  p: [S(/^PHOSPHATE ROCK$/, /mine/, 'Phosphate rock, at the mine')],
  pge: ['Platinum', 'Palladium', 'Rhodium', 'Iridium', 'Ruthenium'].map(PGM),
  k: [S(/^POTASH$/, /K2O.*All products/, 'All products, at the mine', 'dollars per metric ton of K2O', 'dollars per metric ton'), S(/^POTASH$/, /K2O.*MOP/, 'Muriate, at the mine', 'dollars per metric ton of K2O', 'dollars per metric ton')],
  pumice: [S(/^PUMICE/, /mine/, 'At the mine or mill')],
  re: [S(/^RHENIUM$/, /Metal/, 'Metal'), S(/^RHENIUM$/, /perrhenate/, 'Ammonium perrhenate')],
  rb: [S(/^RUBIDIUM$/, /^1.gram ampoules/, 'Metal, laboratory lots')],
  sandgravel: [S(/^SAND AND GRAVEL \(CONSTRUCTION\)$/, /average/, 'For construction')],
  sc: [S(/^SCANDIUM$/, /Scandium oxide/, 'Scandium oxide')],
  se: [S(/^SELENIUM$/, /United States/, 'United States')],
  silica: [S(/^SAND AND GRAVEL \(INDUSTRIAL\)$/, /average/, 'Industrial sand'), S(/^QUARTZ/, /range of value/, 'High-purity quartz, ground')],
  na: [S(/^SODA ASH$/, /Dollars per metric ton/, 'Soda ash'), S(/^SALT$/, /Rock salt/, 'Rock salt')],
  sr: [S(/^STRONTIUM$/, /celestite/, 'Celestite, imported')],
  s: [S(/^SULFUR$/, /elemental/, 'Elemental sulfur')],
  talc: [S(/^TALC/, /milled/, 'Milled')],
  ta: [S(/^TANTALUM$/, /tantalite.*of tantalum oxide/, 'Tantalite', 'dollars per kilogram of tantalum oxide', 'dollars per kilogram')],
  te: [S(/^TELLURIUM$/, /United States/, 'United States')],
  tl: [S(/^THALLIUM$/, /metal/, 'Metal, laboratory lots')],
  th: [S(/^THORIUM$/, /France/, 'Compounds, imported from France')],
  sn: [S(/^TIN$/, /New York/, 'New York dealer'), S(/^TIN$/, /London/, 'London Metal Exchange')],
  ti: [S(/^TITANIUM MINERAL/, /Rutile/, 'Rutile, Australia'), S(/^TITANIUM MINERAL/, /Ilmenite and leucoxene/, 'Ilmenite, Australia'), S(/^TITANIUM AND/, /per kilogram/, 'Sponge metal')],
  w: [S(/^TUNGSTEN$/, /concentrate.*of tungsten trioxide/, 'Concentrate, Rotterdam', 'dollars per 7.93 kilograms of tungsten', 'dollars per dry metric ton unit')],
  v: [S(/^VANADIUM$/, /pentoxide/, 'Vanadium pentoxide, China')],
  zeolites: [S(/^ZEOLITES/, /range/, 'Natural')],
  zn: [S(/^ZINC$/, /North American/, 'North America'), S(/^ZINC$/, /London/, 'London Metal Exchange')],
  zr: [S(/^ZIRCONIUM AND HAFNIUM$/, /Premium grade/, 'Zircon, premium, delivered to China'), S(/^ZIRCONIUM AND HAFNIUM$/, /sponge/, 'Zirconium sponge')],
};
// Prices closer to the day: the series of the Central Bank of Chile, what each is a price of, and who sets it. All in U.S. dollars.
const MARKET = {
  au: { series: 'F019.PPB.PRE.44.D', name: 'Gold', label: null, unit: 'dollars per troy ounce', origin: 'metal exchange' },
  ag: { series: 'F019.PPB.PRE.45.D', name: 'Silver', label: null, unit: 'dollars per troy ounce', origin: 'metal exchange' },
  cu: { series: 'F019.PPB.PRE.100.D', name: 'Copper', label: 'Grade A copper, settlement', unit: 'dollars per pound', origin: 'London Metal Exchange' },
  li: { series: 'F019.PPB.PRE.37.D', name: 'Lithium', label: 'Lithium carbonate, 99.5%, South America. Published once a week', unit: 'dollars per kilogram', origin: 'Asian Metal' },
};
// How far back each comparison goes, and how many days earlier a price may be to stand for that day: holidays leave gaps.
const SPANS = [['w1', '1 week', '7 days', 5], ['w2', '2 weeks', '14 days', 5], ['m1', '1 month', '1 month', 10], ['m3', '3 months', '3 months', 10], ['m6', '6 months', '6 months', 10]];
// Monthly averages of the World Bank, for what has no daily price: the column of its file, the unit it must have there (from),
// what it is a price of, and the factor that turns it into the unit shown. The words are from the file's own description, which also says
// that iron ore is a price per dry ton since 2008, whatever the head of the column says.
const POUND = 1 / 2204.62262; // of a metric ton
const month = (name, column, label, unit = 'dollars per pound', from = '($/mt)', factor = unit === 'dollars per pound' ? POUND : 1) => ({ series: 'wb:' + column, name, column, label, unit, from, factor });
const MONTHLY = {
  au: month('Gold', 'Gold', null, 'dollars per troy ounce', '($/troy oz)'),
  ag: month('Silver', 'Silver', null, 'dollars per troy ounce', '($/troy oz)'),
  cu: month('Copper', 'Copper', 'London Metal Exchange'),
  pge: month('Platinum', 'Platinum', null, 'dollars per troy ounce', '($/troy oz)'),
  al: month('Aluminum', 'Aluminum', 'London Metal Exchange'),
  pb: month('Lead', 'Lead', 'London Metal Exchange'),
  zn: month('Zinc', 'Zinc', 'London Metal Exchange'),
  ni: month('Nickel', 'Nickel', 'London Metal Exchange'),
  sn: month('Tin', 'Tin', 'London Metal Exchange'),
  fe: month('Iron', 'Iron ore, cfr spot', 'Ore of 62% iron, delivered to China', 'dollars per dry metric ton', '($/dmtu)'),
  p: month('Phosphate', 'Phosphate rock', 'Phosphate rock, North Africa', 'dollars per metric ton'),
  k: month('Potash', 'Potassium chloride', 'Potassium chloride, delivered to Brazil', 'dollars per metric ton'),
  coal: month('Coal', 'Coal, Australian', 'Thermal coal, Australia', 'dollars per metric ton'),
};
const OLD_MONTH_DAYS = 95; // from the first of the month: the next is out about 35 days after it, holidays and delays aside
const OLD_DAYS = 21; // a price older than this says nothing about now; weekly lithium can miss two weeks at a Chinese holiday

const NOTES = {
  u: 'The USGS gives no price of uranium.',
  li: 'Adjusted for inflation by the USGS.',
};

const tidy = (n) => (n === null ? null : Number((n / 100).toPrecision(12)));

// The one stored series a wanted one stands for. Two answers would mean the words no longer tell the series apart: better none than the wrong one.
function matchOf(want, all) {
  const found = all.filter((g) => want.chapter.test(g.chapter) && want.series.test(g.series));
  return found.length === 1 ? found[0] : null;
}

// What a new release changed that this list does not know: for the sync to report.
function changedSeries(rows) {
  const all = [...new Map(rows.map((r) => [[r.chapter, r.commodity, r.series, r.unit].join('|'), r])).values()];
  const lost = [];
  const units = [];
  for (const want of Object.entries(SERIES).flatMap(([code, list]) => list.map((w) => ({ ...w, name: code + ', ' + w.label })))) {
    const found = matchOf(want, all);
    if (!found) lost.push(want.name);
    else if (want.from && found.unit !== want.from) units.push(want.name + ' (' + found.unit + ')');
  }
  return { lost, units };
}

// Every mineral with its series: yearly figures, first year first. Prices in cents are given in dollars.
async function readPrices(db, { ready = readToken() !== null, now = today() } = {}) {
  const release = (await db.query('SELECT year, title, url, uploaded_at AS "uploadedAt", loaded_at AS "loadedAt" FROM app.price_release')).rows[0] ?? null;
  const groups = new Map();
  for (const r of (await db.query('SELECT chapter, commodity, series, unit, year, value, low, high, shown, estimated, note FROM app.price ORDER BY chapter, commodity, series, unit, year')).rows) {
    const key = [r.chapter, r.commodity, r.series, r.unit].join('|');
    if (!groups.has(key)) groups.set(key, { chapter: r.chapter, series: r.series, unit: r.unit, years: [] });
    const cents = /^cents /.test(r.unit);
    // What the USGS says of the latest figure: which product, whose price.
    groups.get(key).note = r.note?.replace(/^Estimated\.(?: -- )?/, '').replaceAll(' -- ', ' ') || null;
    groups.get(key).years.push({
      year: r.year, value: cents ? tidy(r.value) : r.value, low: cents ? tidy(r.low) : r.low, high: cents ? tidy(r.high) : r.high,
      // W, NA and other words, for a year without a figure.
      shown: r.value === null && r.low === null ? r.shown : null, estimated: r.estimated,
    });
  }
  const all = [...groups.values()];
  const minerals = (await db.query('SELECT code, name FROM app.mineral ORDER BY name')).rows.map(({ code, name }) => {
    const missing = [];
    const series = (SERIES[code] ?? []).flatMap((want) => {
      const found = matchOf(want, all);
      if (!found) { missing.push(want.label); return []; }
      const unit = want.unit && found.unit === want.from ? want.unit : found.unit;
      return [{ label: want.label, unit: unit.replace(/^cents /, 'dollars '), title: [found.series, found.note].filter(Boolean).join('. '), years: found.years }];
    }).filter((s) => s.years.some((y) => y.value !== null || y.low !== null));
    return { code, name, series, note: [NOTES[code], missing.length > 0 && 'Not found in this release of the USGS: ' + missing.join('; ') + '.'].filter(Boolean).join(' ') || null };
  });
  return { release, minerals, market: await readMarket(db, ready, now) };
}

// For each series the newest price, how it stood 1 week to 6 months before that, and the line of those 6 months.
async function readMarket(db, ready, now) {
  const { rows } = await db.query(
    `SELECT l.series, l.day::text, l.value, l.day < $4::date - CASE WHEN l.series LIKE 'wb:%' THEN $6::int ELSE $5::int END AS old,
            (SELECT jsonb_object_agg(s.key, jsonb_build_object('day', p.day, 'value', p.value))
               FROM unnest($1::text[], $2::text[], $3::int[]) AS s (key, span, gap)
               JOIN LATERAL (SELECT day, value FROM app.market_price b WHERE b.series = l.series AND b.day <= l.day - s.span::interval ORDER BY b.day DESC LIMIT 1) p
                 ON p.day >= l.day - s.span::interval - s.gap * interval '1 day') AS before,
            (SELECT jsonb_agg(jsonb_build_array(b.day, b.value) ORDER BY b.day) FROM app.market_price b WHERE b.series = l.series AND b.day >= l.day - interval '6 months') AS line
       FROM (SELECT DISTINCT ON (series) series, day, value FROM app.market_price ORDER BY series, day DESC) l`,
    [SPANS.map(([key]) => key), SPANS.map(([, , span]) => span), SPANS.map(([, , , gap]) => gap), now, OLD_DAYS, OLD_MONTH_DAYS]
  );
  // Sections with ranked ground, of every commodity followed, whether or not it has a price here.
  const ground = !(await require('./sync/targets').isBuilt(db)) ? null : Object.fromEntries((await db.query("SELECT substr(key, 3) AS code, count(DISTINCT section_id)::int AS n FROM app.section_target, jsonb_each(found) WHERE key LIKE 'l\\_%' AND value::int > 0 GROUP BY 1")).rows.map((r) => [r.code, r.n]));
  // How the last reading of a source went, and when it last went well.
  const reading = async (source) => {
    const last = (await db.query("SELECT status, message FROM meta.sync_run WHERE source_code = $1 AND status <> 'running' ORDER BY id DESC LIMIT 1", [source])).rows[0];
    const readAt = (await db.query("SELECT max(finished_at) AS at FROM meta.sync_run WHERE source_code = $1 AND status IN ('ok', 'warning')", [source])).rows[0].at;
    return { readAt, problem: last?.status === 'failed' ? last.message : null, partial: last?.status === 'warning' ? last.message : null };
  };
  const priceOf = (code, m, every) => {
    const r = m && rows.find((x) => x.series === m.series);
    if (!r) return null;
    const factor = m.factor ?? 1;
    const changes = Object.fromEntries(Object.entries(r.before ?? {}).map(([key, p]) => [key, { day: p.day, value: p.value * factor, percent: (r.value / p.value - 1) * 100 }]));
    return { code, every, name: m.name, label: [m.label, m.origin && (m.label ? '(' + m.origin + ')' : m.origin[0].toUpperCase() + m.origin.slice(1))].filter(Boolean).join(' '), unit: m.unit, day: r.day, old: r.old, value: r.value * factor, changes, line: r.line.map(([day, v]) => [day, v * factor]) };
  };
  // One price per mineral: the daily one, unless there is none, or it is old and the monthly one is newer.
  const prices = [...new Set([...Object.keys(MARKET), ...Object.keys(MONTHLY)])].map((code) => {
    const [day, average] = [priceOf(code, MARKET[code], 'day'), priceOf(code, MONTHLY[code], 'month')];
    return day && (!day.old || !average || (average.old && day.day >= average.day)) ? day : average;
  }).filter(Boolean);
  const [daily, monthly] = [await reading('bcch_prices'), await reading('wb_prices')];
  return { daily: { ready, ...daily }, monthly, ground, spans: SPANS.map(([key, label]) => ({ key, label })), prices };
}

module.exports = { readPrices, changedSeries, SERIES, MARKET, MONTHLY, OLD_DAYS };
