// Which price series of the USGS stand for which mineral, the one to show first in front. Information only: no score reads this.
'use strict';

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
async function readPrices(db) {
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
  return { release, minerals };
}

module.exports = { readPrices, changedSeries, SERIES };
