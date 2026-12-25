// Which price series of the USGS stand for which mineral, the one to show first in front. Information only: no score reads this.
'use strict';

// Per mineral of app.mineral: the chapter, what the series says, how the page names it, and the unit where the USGS's is not enough.
// The words are matched, not whole titles, since the USGS edits them from year to year.
const S = (chapter, series, label, unit) => ({ chapter, series, label, unit });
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
  be: [S(/^BERYLLIUM$/, /beryllium/, 'In beryllium-copper alloy', 'dollars per kilogram of beryllium')],
  bi: [S(/^BISMUTH$/, /average/, 'Metal')],
  b: [S(/^BORON$/, /imports/, 'Imported')],
  cd: [S(/^CADMIUM$/, /metal/, 'Metal')],
  cs: [S(/^CESIUM$/, /^1.gram ampoules of 99\.8/, 'Metal, laboratory lots')],
  cr: [S(/^CHROMIUM$/, /Chromite ore/, 'Chromite ore'), S(/^CHROMIUM$/, /Ferrochromium/, 'Ferrochromium', 'dollars per pound of chromium'), S(/^CHROMIUM$/, /Chromium metal/, 'Metal')],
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
  mn: [S(/^MANGANESE$/, /China/, 'Ore, delivered to China', 'dollars per 10 kilograms of manganese')],
  hg: [S(/^MERCURY$/, /imports/, 'Imported')],
  mica: [S(/^MICA/, /Scrap and flake/, 'Scrap and flake'), S(/^MICA/, /Ground: Dry/, 'Ground, dry')],
  mo: [S(/^MOLYBDENUM$/, /average/, 'Average')],
  ni: [S(/^NICKEL$/, /Dollars per pound/, 'London Metal Exchange')],
  nb: [S(/^NIOBIUM/, /ferroniobium/, 'Ferroniobium')],
  perlite: [S(/^PERLITE$/, /mine/, 'At the mine')],
  p: [S(/^PHOSPHATE ROCK$/, /mine/, 'Phosphate rock, at the mine')],
  pge: ['Platinum', 'Palladium', 'Rhodium', 'Iridium', 'Ruthenium'].map(PGM),
  k: [S(/^POTASH$/, /All products/, 'All products, at the mine', 'dollars per metric ton of K2O'), S(/^POTASH$/, /MOP/, 'Muriate, at the mine', 'dollars per metric ton of K2O')],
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
  ta: [S(/^TANTALUM$/, /tantalite/, 'Tantalite', 'dollars per kilogram of tantalum oxide')],
  te: [S(/^TELLURIUM$/, /United States/, 'United States')],
  tl: [S(/^THALLIUM$/, /metal/, 'Metal')],
  th: [S(/^THORIUM$/, /France/, 'Compounds, imported from France')],
  sn: [S(/^TIN$/, /New York/, 'New York dealer'), S(/^TIN$/, /London/, 'London Metal Exchange')],
  ti: [S(/^TITANIUM MINERAL/, /Rutile/, 'Rutile, Australia'), S(/^TITANIUM MINERAL/, /Ilmenite and leucoxene/, 'Ilmenite, Australia'), S(/^TITANIUM AND/, /per kilogram/, 'Sponge metal')],
  w: [S(/^TUNGSTEN$/, /concentrate/, 'Concentrate, Rotterdam', 'dollars per 7.93 kilograms of tungsten')],
  v: [S(/^VANADIUM$/, /pentoxide/, 'Vanadium pentoxide')],
  zeolites: [S(/^ZEOLITES/, /range/, 'Natural')],
  zn: [S(/^ZINC$/, /North American/, 'North America'), S(/^ZINC$/, /London/, 'London Metal Exchange')],
  zr: [S(/^ZIRCONIUM AND HAFNIUM$/, /Premium grade/, 'Zircon, premium, delivered to China'), S(/^ZIRCONIUM AND HAFNIUM$/, /sponge/, 'Zirconium sponge')],
};
const NOTES = {
  u: 'The USGS gives no price of uranium.',
  li: 'Adjusted for inflation by the USGS.',
};

const tidy = (n) => (n === null ? null : Number((n / 100).toPrecision(12)));

// Every mineral with its series: yearly figures, first year first. Prices in cents are given in dollars.
async function readPrices(db) {
  const release = (await db.query('SELECT year, title, url, uploaded_at AS "uploadedAt", loaded_at AS "loadedAt" FROM app.price_release')).rows[0] ?? null;
  const groups = new Map();
  for (const r of (await db.query('SELECT chapter, commodity, series, unit, year, value, low, high, shown, estimated FROM app.price ORDER BY chapter, commodity, series, unit, year')).rows) {
    const key = [r.chapter, r.commodity, r.series, r.unit].join('|');
    if (!groups.has(key)) groups.set(key, { chapter: r.chapter, series: r.series, unit: r.unit, years: [] });
    const cents = /^cents /.test(r.unit);
    groups.get(key).years.push({
      year: r.year, value: cents ? tidy(r.value) : r.value, low: cents ? tidy(r.low) : r.low, high: cents ? tidy(r.high) : r.high,
      // W, NA and other words, for a year without a figure.
      shown: r.value === null && r.low === null ? r.shown : null, estimated: r.estimated,
    });
  }
  const all = [...groups.values()];
  const minerals = (await db.query('SELECT code, name FROM app.mineral ORDER BY name')).rows.map(({ code, name }) => {
    const series = (SERIES[code] ?? []).flatMap((want) => {
      const found = all.filter((g) => want.chapter.test(g.chapter) && want.series.test(g.series));
      // Two answers would mean the words no longer tell the series apart: better none than the wrong one.
      return found.length !== 1 ? [] : [{ label: want.label, unit: (want.unit ?? found[0].unit).replace(/^cents /, 'dollars '), title: found[0].series, years: found[0].years }];
    }).filter((s) => s.years.some((y) => y.value !== null || y.low !== null));
    return { code, name, series, note: NOTES[code] ?? null };
  });
  return { release, minerals };
}

module.exports = { readPrices, SERIES };
