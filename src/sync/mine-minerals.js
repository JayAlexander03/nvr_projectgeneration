// The words and codes by which the USGS and the state surveys name the minerals of app.mineral.
'use strict';

const text = (value) => (value === null || value === undefined || String(value).trim() === '' ? null : String(value).trim());

// Per mineral: the name under which MRDS keeps it (the first of app.mineral.record_names) and the words that mean it.
// Thorium, scandium or uranium alone are not rare earths. Words that a list also uses for something else are left out.
const RARE_EARTHS = 'rare[\\s-]*ear?ths?|[HL]?REEs?|cerium|lanthanum|yttrium|neodymium|praseodymium|samarium|europium|gadolinium|terbium|dysprosium|'
  + 'holmium|erbium|thulium|ytterbium|lutetium|monazite|xenotime|bastn(?:ae|\u00e4|a)site|allanite|euxenite|samarskite|fergusonite|gadolinite|cerite|cerianite|'
  + 'synch[iy]site|parisite|ancylite';
const WORDS = {
  au: ['Gold', 'gold'],
  ag: ['Silver', 'silver'],
  cu: ['Copper', 'copper'],
  ree: ['REE', RARE_EARTHS],
  f: ['Fluorine-Fluorite', 'fluorite|flourite|fluorspare?|flourspar|fluorine'],
  al: ['Aluminum', 'aluminum|bauxite|alunite'],
  sb: ['Antimony', 'antimony|stibnite'],
  as: ['Arsenic', 'arsenic|asenic'],
  asb: ['Asbestos', 'asbestos|asbestiform'],
  ba: ['Barium-Barite', 'barium|barite'],
  bentonite: ['Bentonite', 'bentonite|montmorillonite|hectorite'],
  be: ['Beryllium', 'beryllium|beryl'],
  bi: ['Bismuth', 'bismuth'],
  b: ['Boron-Borates', 'boron|borates?|borax'],
  cd: ['Cadmium', 'cadmium'],
  cs: ['Cesium', 'cesium'],
  cr: ['Chromium', 'chromium|chromite'],
  clay: ['Clay', "(?<!special )clays?|fuller'?s earth"],
  coal: ['Coal', 'coal|lignite'],
  co: ['Cobalt', 'cobalt'],
  corundum: ['Corundum', 'corundum|emery'],
  stone: ['Stone', '(?<!dimension )stone(?!,? dimension)|(?:crushed|lightweight|light weight) (?:stone|aggregates?)'],
  diatomite: ['Diatomite', 'diatomite|diatomaceous earth'],
  dimstone: ['Stone, Dimension', 'dimension stone|stone,? dimension|granite|(?<!limestone and )marble|slate|flagstone|sandstone|travertine'],
  feldspar: ['Feldspar', 'feldspar|fedspar'],
  ga: ['Gallium', 'gallium'],
  garnet: ['Garnet', 'garnet'],
  gems: ['Gemstone', 'gemstones?|gem|semiprecious|turquoise|opal|jasper|jade|diamond|sapphire|ruby'],
  ge: ['Germanium', 'germanium'],
  graphite: ['Graphite', 'graphite'],
  gypsum: ['Gypsum-Anhydrite', 'gypsum|gypsite|anhydrite'],
  hf: ['Hafnium', 'hafnium'],
  in: ['Indium', 'indium'],
  fe: ['Iron', 'iron'],
  kaolin: ['Kaolin', 'kaolin|kaolinite'],
  kyanite: ['Kyanite', 'kyanite|sillimanite|andalusite'],
  pb: ['Lead', 'lead'],
  limestone: ['Limestone, General', 'limestone|dolomite'],
  li: ['Lithium', 'lithium'],
  magnesite: ['Magnesite', 'magnesite|magnesium(?! sul(?:f|ph)ate)'],
  mn: ['Manganese', 'manganese'],
  hg: ['Mercury', 'mercury|quicksilver'],
  mica: ['Mica', 'mica'],
  mo: ['Molybdenum', 'molybdenum'],
  ni: ['Nickel', 'nickel'],
  nb: ['Niobium (Columbium)', 'niobium|columbium|columbite'],
  olivine: ['Olivine', 'olivine'],
  perlite: ['Perlite', 'perlite'],
  p: ['Phosphorus-Phosphates', 'phosph(?:ates?|orus|orites?)'],
  pge: ['PGE', 'platinum|palladium|rhodium|iridium|ruthenium|osmium|PGEs?|PGMs?'],
  k: ['Potassium', 'potassium|potash'],
  pumice: ['Pumice', 'pumice|pumicite|cinders?'],
  re: ['Rhenium', 'rhenium'],
  rb: ['Rubidium', 'rubidium'],
  sandgravel: ['Sand and Gravel, Construction', 'gravel'],
  sc: ['Scandium', 'scandium'],
  se: ['Selenium', 'selenium'],
  silica: ['Silica', 'silica|silicon|quartz(?!\\s*\\(?crystal)'],
  na: ['Sodium', 'sodium|salt|halite|trona|soda ash'],
  sr: ['Strontium', 'strontium|celestite'],
  s: ['Sulfur', 'sul(?:f|ph)[ue]r'],
  talc: ['Talc-Soapstone', 'talc|soapstone'],
  ta: ['Tantalum', 'tantalum|tantalite'],
  te: ['Tellurium', 'tellurium'],
  tl: ['Thallium', 'thallium'],
  th: ['Thorium', 'thorium|thorite'],
  sn: ['Tin', 'tin|cassiterite'],
  ti: ['Titanium', 'titanium|ilmenite|rutile|leucoxene'],
  w: ['Tungsten', 'tungsten|scheelite|wolframite'],
  u: ['Uranium', 'uranium|uraninite|pitchblende|U3O8|carnotite|autunite|torbernite|uranophane|coffinite'],
  v: ['Vanadium', 'vanadium|carnotite|roscoelite'],
  vermiculite: ['Vermiculite', 'vermiculite'],
  wollastonite: ['Wollastonite', 'wollastonite'],
  zeolites: ['Zeolites', 'zeolites?'],
  zn: ['Zinc', 'zinc'],
  zr: ['Zirconium', 'zirconium|zircon'],
};
const NAME = Object.fromEntries(Object.entries(WORDS).map(([code, [name]]) => [code, name]));
const PATTERN = Object.fromEntries(Object.entries(WORDS).map(([code, [, words]]) => [code, new RegExp('\\b(?:' + words + ')\\b', 'gi')]));

// The codes of MRDS, which Utah uses too; CLY1 is bentonite, CLY3 kaolin, STN1 crushed and STN2 building stone. BRI, BIT, HUM and others that stand for none of the 76 are left out.
const UTAH = Object.fromEntries(Object.entries({
  ree: 'REE RAE MON Y LA CE YB ND', f: 'F', au: 'AU', ag: 'AG', cu: 'CU', al: 'AL AL3', sb: 'SB', as: 'AS', asb: 'ASB', ba: 'BA', bentonite: 'CLY1 CLY_BN CLY_H CLY_M', be: 'BE', bi: 'BI', b: 'B',
  cd: 'CD', cs: 'CS', cr: 'CR', clay: 'CLY CLY5 CLY7', kaolin: 'CLY3', coal: 'COA COA3 COA4', co: 'CO', stone: 'STN STN1 LWA', diatomite: 'DIT', dimstone: 'STN2 GRT MBL SLA SST', feldspar: 'FLD', ga: 'GA', garnet: 'GAR',
  gems: 'GEM', ge: 'GE', graphite: 'GRF', gypsum: 'GYP', hf: 'HF', in: 'IN', fe: 'FE', kyanite: 'KYN', pb: 'PB', limestone: 'LST LST2 DOL DOL1 DOL2', li: 'LI', magnesite: 'MG', mn: 'MN', hg: 'HG', mica: 'MIC',
  mo: 'MO', ni: 'NI', nb: 'NB', perlite: 'PER', p: 'P', pge: 'PGE PT PD', k: 'K', pumice: 'PUM VOL', re: 'RE', rb: 'RB', sandgravel: 'SDG', sc: 'SC', se: 'SE', silica: 'SIL QTZ', na: 'NA HAL', sr: 'SR',
  s: 'S', talc: 'TLC', ta: 'TA', te: 'TE', tl: 'TL', th: 'TH', sn: 'SN', ti: 'TI', w: 'W', u: 'U', v: 'V', vermiculite: 'VRM', zeolites: 'ZEO', zn: 'ZN', zr: 'ZR',
}).map(([code, codes]) => [code, codes.split(' ')]));

// New Mexico, Nevada and Wyoming write some minerals as chemical signs. Read only where a sign stands alone between commas.
const SIGNS = new Map('au ag cu sb as ba be bi cd cs cr co ga ge hf in fe pb li mg mn hg mo ni nb pt pd re rb sc se sr ta te tl th sn ti w u v zn zr f s'.split(' ')
  .map((sign) => [sign[0].toUpperCase() + sign.slice(1), { pt: 'pge', pd: 'pge', mg: 'magnesite' }[sign] ?? sign]));
const spellOut = (value) => (text(value) ?? '').split(/([,;.&]|\s+and\s+|\?)/).map((part) => {
  const code = SIGNS.get(part.trim());
  return code ? part.replace(part.trim(), code === 'pge' ? 'platinum' : code === 'f' ? 'fluorite' : code === 's' ? 'sulfur' : NAME[code].split(/[\s-]/)[0]) : part;
}).join('');

// The survey of old workings in Colorado mixes words, signs and words cut off at 20 letters.
const WORKINGS = {
  AU: 'gold', AG: 'silver', SILVR: 'silver', SILV: 'silver', SIL: 'silver', CU: 'copper', CU2: 'copper', COP: 'copper', CHALCOPRITE: 'copper', PB: 'lead', GALENA: 'lead', ZN: 'zinc', ZNC: 'zinc', FE: 'iron',
  MN: 'manganese', RHODOCHR: 'manganese', MO: 'molybdenum', MOLY: 'molybdenum', MOLYBDENITE: 'molybdenum', W: 'tungsten', U: 'uranium', HG: 'mercury', TE: 'tellurium', PT: 'platinum', PD: 'palladium', BE: 'beryllium',
  BERY: 'beryl', BI: 'bismuth', BISMITH: 'bismuth', CO: 'cobalt', AS: 'arsenic', SB: 'antimony', BARI: 'barite', F: 'fluorite', MUSC: 'mica', MUSCOVITE: 'mica', ANTHRACITE: 'coal', ANTHRACITIC: 'coal', FELDSP: 'feldspar', QTZ: 'quartz', AGATE: 'gemstone', AMETHYST: 'gemstone',
};
// In plain words, each doubt behind the mineral it is about: "GOLD(?)" and "COPPER OR IRON" are doubts, and one that comes first is about them all.
function workingsMinerals(value) {
  const all = (text(value) ?? '').toUpperCase();
  // Words that only repeat the category of the opening.
  if (/^\W*(\?|INDUSTRIAL MATERIAL$|METALS$|UNK|POSS|PROB|ASSUMED)/.test(all)) return '';
  return all.replace(/\bRUBY ANT\w*/g, '').replace(/\(\?\)/g, '?').replace(/([A-Z0-9]+) (?:AND\/)?OR ([A-Z0-9]+)/g, '$1?,$2?').replace(/\bPOSS?I?BLE?Y?\b/g, 'POSSIBLY')
    .replace(/\s*(?:[/&;.+-]|\bAND\b)\s*/g, ',').replace(/[A-Z0-9]+/g, (word) => WORKINGS[word] ?? word).toLowerCase();
}

// Wyoming has a column per commodity. Its aggregate is sand and gravel or crushed stone: see wyoming in mines.js.
const WYOMING = {
  au: ['CS_Au'], ag: ['CS_Ag'], cu: ['CS_Cu'], ni: ['CS_Ni'], pb: ['CS_Pb'], zn: ['CS_Zn'], pge: ['CS_PtGrp'], fe: ['CS_Fe'], al: ['CS_Al'], ti: ['CS_Ti'], mn: ['CS_Mn'], mo: ['CS_Mo'], ree: ['CS_REE'],
  u: ['CS_U'], th: ['CS_Th'], coal: ['CS_Coal'], na: ['CS_Trona'], graphite: ['CS_Graphite'], limestone: ['CS_Ls'], silica: ['CS_SiO2'], bentonite: ['CS_Bent'], gypsum: ['CS_Gyp'], p: ['CS_Phos'],
  zeolites: ['CS_Zeolite'], stone: ['CS_Stone'], gems: ['CS_Jade', 'CS_Diamond', 'CS_Jasper', 'CS_Opal', 'CS_O_Gems', 'CS_Lap'], be: ['CS_Beryl'], corundum: ['CS_Corundum'], garnet: ['CS_Garnet'],
};

// Whether the text names one of the words and neither doubts it ("euxenite?") nor denies it ("no rare earths").
// A question mark, a "no" or a "probably" reaches as far as the next comma or stop: "Thorium, cerium, uranium?" doubts only the uranium.
function names(value, code) {
  const all = text(value) ?? '';
  return [...all.matchAll(PATTERN[code])].some((m) => {
    const after = all.slice(m.index + m[0].length);
    const before = all.slice(0, m.index);
    return !/^[^,;.()]*\?/.test(after) && !/^\s*((is|are|was|were)\s+)?(not|absent|lacking)\b/i.test(after)
      && !/\b(no|not|nor|without|lacks?|probably|possibly|appear(s|ed)? to be)\b[^,;.]*$/i.test(before);
  });
}

// Fluorine in phosphate rock is not fluorite.
const isPhosphate = (value) => text(value) !== null && String(value).search(PATTERN.p) >= 0;
const held = (code, more = {}) => ({ mineral: code, ...more });

// The minerals of a record from its own list of them, or only `among` some where the text is a description.
function fromText(value, among = Object.keys(WORDS)) {
  return among.filter((code) => names(value, code)).map((code) => held(code, code === 'f' && isPhosphate(value) ? { whyNot: 'phosphate' } : {}));
}

module.exports = { NAME, UTAH, WYOMING, fromText, names, spellOut, workingsMinerals, held, isPhosphate };
