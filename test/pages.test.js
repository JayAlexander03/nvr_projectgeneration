'use strict';

// The pages share one menu, in one order, and each marks itself in it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const PUBLIC = path.join(__dirname, '..', 'public');
const MENU = ['explorer', 'alerts', 'candidates', 'companies', 'commodities', 'rules', 'data-health'];

test('every page has the same menu and marks itself', () => {
  const pages = fs.readdirSync(PUBLIC).filter((f) => f.endsWith('.html') && fs.readFileSync(path.join(PUBLIC, f), 'utf8').includes('aria-label="Pages"')).map((f) => f.slice(0, -5));
  assert.deepEqual(pages.sort(), [...MENU].sort());
  for (const page of pages) {
    const nav = fs.readFileSync(path.join(PUBLIC, page + '.html'), 'utf8').match(/<nav aria-label="Pages">([\s\S]*?)<\/nav>/)[1];
    const links = [...nav.matchAll(/<a href="\/([a-z-]+)\.html"([^>]*)>/g)];
    assert.deepEqual(links.map((l) => l[1]), MENU, page);
    assert.deepEqual(links.filter((l) => l[2].includes('aria-current="page"')).map((l) => l[1]), [page], page);
    assert.deepEqual(links.filter((l) => l[2].includes('class="apart"')).map((l) => l[1]), ['rules'], page);
  }
});
