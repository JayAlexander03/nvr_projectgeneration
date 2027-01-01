// The link of a claim to its page at BLM (public/blm.js). Needs no database.
const test = require('node:test');
const assert = require('node:assert/strict');

test('a claim opens at BLM by its serial number, in a new tab that is not told where it came from', async () => {
  const { atBlm } = await import('../public/blm.js');
  const el = (tag, attributes, ...children) => ({ tag, ...attributes, children });
  const link = atBlm(el, 'UT106886561');
  assert.equal(link.href, 'https://reports.blm.gov/report.cfm?application=MLRS&report=134&sn=%22UT106886561%22');
  assert.deepEqual([link.target, link.rel, link.children], ['_blank', 'noopener noreferrer', ['UT106886561 ↗']]);
  assert.match(link['aria-label'], /UT106886561 at BLM/);
  assert.deepEqual(atBlm(el, 'UT106886561', 'Open at BLM').children, ['Open at BLM']);
});
