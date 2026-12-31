// The commodity a Notice or Plan of Operations names, in plain words: BLM writes 'GOLD, LODE', 'URANIUM, (U308 CONTENT)' or 'To Be Defined'.
'use strict';

const NOTHING = /^(none|to be defined|unknown|not applicable|n\/?a)$/i;
const NAMES = [
  [/^metals?, precious/i, 'Precious metals'], [/^metalliferous/i, 'Metals'], [/^clay, bentonite/i, 'Bentonite clay'], [/^barium/i, 'Barite'], [/^fluorspar/i, 'Fluorite'],
  [/^gemstones?\b/i, 'Gemstones'], [/^uranium/i, 'Uranium'], [/^rare earth/i, 'Rare earth elements'], [/limestone/i, 'Limestone'], [/^all (locatable )?minerals/i, 'All minerals'], [/^other locatable/i, 'Other minerals'],
];

function statedName(text) {
  const raw = (text ?? '').trim();
  if (raw === '' || NOTHING.test(raw)) return null;
  const known = NAMES.find(([pattern]) => pattern.test(raw));
  if (known) return known[1];
  const word = raw.split(',')[0].replace(/-S$/i, '').trim().toLowerCase();
  return word === '' ? null : word.charAt(0).toUpperCase() + word.slice(1);
}

module.exports = { statedName };
