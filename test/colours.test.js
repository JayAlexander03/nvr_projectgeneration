// The colours of the map are defined once, in public/colours.js.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const read = (name) => fs.readFileSync(path.join(PUBLIC, name), 'utf8');
const colours = Object.fromEntries([...read('colours.js').matchAll(/^ {2}.*$/gm)].flatMap(([line]) => [...line.matchAll(/'?([a-z-]+)'?: '(#[0-9a-f]{6})'/g)].map(([, name, hex]) => [name, hex])));

test('a script of the map types none of the shared colours again', () => {
  assert.ok(Object.keys(colours).length > 20);
  for (const name of fs.readdirSync(PUBLIC).filter((n) => n.endsWith('.js') && n !== 'colours.js')) {
    const text = read(name).toLowerCase();
    const found = Object.values(colours).filter((hex) => text.includes(hex) || text.includes([1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')));
    assert.deepEqual(found, [], name);
  }
});

test('every map colour the key asks for exists', () => {
  const rules = read('app.css').replace(/:root \{[^}]*\}/, ''); // that block has the colours of the interface
  assert.deepEqual(Object.values(colours).filter((hex) => rules.toLowerCase().includes(hex)), [], 'typed again in app.css');
  const asked = [...new Set([...read('app.css').matchAll(/var\(--map-([a-z-]+)\)/g)].map(([, name]) => name))];
  assert.ok(asked.length > 10);
  assert.deepEqual(asked.filter((name) => !(name in colours)), []);
});
