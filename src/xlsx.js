// One sheet out of an Excel file, as text.
'use strict';

const { unzip } = require('./unzip');

const ENTITIES = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };
const plain = (xml) => xml.replace(/&(?:(lt|gt|quot|apos|amp)|#(\d+));/g, (_, name, code) => (name ? ENTITIES[name] : String.fromCodePoint(Number(code))));
const texts = (xml) => [...xml.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((m) => plain(m[1])).join('');
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The rows of the sheet called `title`: each a map of column letters to text. `broken(why)` makes the error to throw.
function readSheet(bytes, title, broken) {
  const file = (name) => unzip(bytes, new RegExp('^' + literal(name) + '$'), broken).toString('utf8');
  const id = [...file('xl/workbook.xml').matchAll(/<sheet [^>]*>/g)].map((m) => m[0]).find((s) => plain(/ name="([^"]*)"/.exec(s)?.[1] ?? '') === title)?.match(/ r:id="([^"]*)"/)?.[1];
  const target = id && [...file('xl/_rels/workbook.xml.rels').matchAll(/<Relationship [^>]*>/g)].map((m) => m[0]).find((r) => r.includes(' Id="' + id + '"'))?.match(/ Target="([^"]*)"/)?.[1];
  if (!target) throw broken('it has no sheet called ' + title);
  const shared = [...file('xl/sharedStrings.xml').matchAll(/<si(?: [^>]*)?>(.*?)<\/si>/gs)].map((m) => texts(m[1]));
  const sheet = file(target.startsWith('/') ? target.slice(1) : 'xl/' + target);
  return [...sheet.matchAll(/<row [^>]*?(?:\/>|>(.*?)<\/row>)/gs)].map((row) => new Map([...(row[1] ?? '').matchAll(/<c ([^>]*?)(?:\/>|>(.*?)<\/c>)/gs)].map(([, about, inside = '']) => {
    const value = /<v>([^<]*)<\/v>/.exec(inside)?.[1];
    const text = / t="s"/.test(' ' + about) ? shared[Number(value)] : value === undefined ? texts(inside) : plain(value);
    return [/(?:^| )r="([A-Z]+)\d+"/.exec(about)?.[1], (text ?? '').trim()];
  })));
}

module.exports = { readSheet };
