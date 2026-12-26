// Oregon's assay sheets name the people who brought the samples, also in the free text. No person may be stored, so
// what could name one is dropped, and with it now and then a harmless word.
'use strict';

const clean = (value) => (value === null || value === undefined ? '' : String(value).replaceAll('\0', '').replace(/\s+/g, ' ').trim());

// Everything behind these is about letters and addresses.
const LETTER = /\b(?:send|sent|mail(?:ed)?|copy|copies|address(?:ed)?|results? to|report to|phone|telephone)\b/i;
const PERSON = /\b(?:propert(?:y|ies)|owners?|owned|ranch|collected|submitted|brought|obtained from|received from|taken by|sampled by|panned by|identified by|run by|assayed by|street|avenue|ave|bldg|building|box \d+|mr|mrs|ms\.|miss|dr|jr|sr|esq)\b|\b\d+ [A-Z]\w+ (?:st|rd|road)\b|\b\d{3}[-. ]\d{4}\b|@/i;
const INITIALS = /\b[A-Z]\. ?[A-Z]/;
const BY_NAME = /\b(?:by|per) [A-Z][a-z]|\bfrom [A-Z][a-z]+ [A-Z]/;
const FORMULA = /^(?:Ag|Al|As|Au|Ba|Be|Bi|Ca|Cd|Ce|Co|Cr|Cu|Fe|Ga|Hg|K|La|Li|Mg|Mn|Mo|Na|Ni|O|P|Pb|Pd|Pt|S|Sb|Se|Si|Sn|Te|Ti|U|V|W|Y|Zn|Zr|C|H|N|F|Cl|NE|NW|SE|SW)+$/;

// The words that the descriptions also write small. A word they only write with a capital may be a name.
const ALSO = ['auger', 'leaner', 'metachert', 'nodular', 'welded'];
function ordinaryWords(texts) {
  const seen = new Map();
  for (const t of texts) for (const [word] of clean(t).matchAll(/(?<![\p{L}'’])\p{Ll}[\p{L}'’]+/gu)) seen.set(word, (seen.get(word) ?? 0) + 1);
  return new Set([...ALSO, ...[...seen].filter(([, n]) => n >= 2).map(([word]) => word)]);
}

function describe(value, ordinary) {
  const kept = [];
  for (const part of clean(value).split(/(?<=[.;,:)])\s+|\s+(?=\()/)) {
    if (LETTER.test(part)) break;
    const names = [...part.matchAll(/(?<![\p{L}'’])\p{Lu}[\p{L}'’]*/gu)].some(([w]) => w.length > 1 && !ordinary.has(w.toLowerCase()) && !FORMULA.test(w));
    if (!names && !PERSON.test(part) && !BY_NAME.test(part) && !INITIALS.test(part)) kept.push(part);
  }
  const left = kept.join(' ').replace(/[\s;,:(-]+$/, '');
  return left === '' || /^(?:note|rock|sample)\W*$/i.test(left) && left !== clean(value) ? null : left;
}

// The name of a mine or claim. "Deeded land", or somebody's property or ranch, is none.
const MINE = /\b(?:mines?|claims?|lodes?|group|prospect|chrome|chromite|molybdenum|gold|silver|copper|iron|placer|limestone|ledge|mining)\b/i;
const OWNED = /\b(?:privated?|own|owned|leas(?:e|es|ed|ing)|personal|residence|deed(?:ed)?|deded|pat+ented|pantented|fee|fee-owned|donation|(?:home|state|open|tide|federal) (?:land|property)|ground)\b/i;
const HOLDING = /\b(?:property|ranch|farm|residence|estate)\b|^(?:the )?old \w+ place$/i;
// "Jane Doe's Claim": such a name, also where it stands alone in the other column, is that of the holder.
const HOLDER = /^([A-Z][a-z]+ [A-Z][a-z]+)['’]s (?:claims?|location|place|prospect)\b/i;
const holders = (values) => new Set(values.map((v) => HOLDER.exec(clean(v))?.[1]).filter(Boolean));

function siteName(value, held = new Set()) {
  const whole = clean(value).replace(/^((?:no name|unnamed|no claim)\b[^(]*?)\s*\([A-Z][a-z]+ [A-Z][a-z]+\)$/i, '$1');
  const parts = whole.split(/\s*[,;()]\s*|\s+-+\s+/).filter(Boolean);
  const owned = (part) => OWNED.test(part) || (HOLDING.test(part) && !MINE.test(part));
  if (parts.some(owned)) return parts.filter((part) => !owned(part) && MINE.test(part) && !INITIALS.test(part)).join(', ') || null;
  if (/\bnigger\b/i.test(whole)) return null; // an old claim name that is nothing to show
  if ((INITIALS.test(whole) && !MINE.test(whole)) || /^(?:mr|mrs|dr|miss)\b/i.test(whole) || HOLDER.test(whole) || held.has(whole)) return null;
  return whole || null;
}

module.exports = { ordinaryWords, describe, siteName, holders };
