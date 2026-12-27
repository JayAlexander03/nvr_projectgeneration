'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createArcgisClient } = require('../src/arcgis');

const LAYER = 'https://example.test/FeatureServer/0';

const reply = (body, { status = 200, headers = {} } = {}) => ({
  ok: status < 400,
  status,
  headers: new Headers(headers),
  text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
});

// A layer holding `ids`; `limit` is the server's own row cap.
function fakeLayer(ids, { limit = 2000, dropFromPages = new Set(), extra = [] } = {}) {
  const requests = [];
  const fetch = async (url, { method, body }) => {
    const p = Object.fromEntries(body);
    requests.push({ url, method, ...p });
    if (p.returnIdsOnly) return reply({ objectIdFieldName: 'OBJECTID', objectIds: [...ids].reverse() });
    const [, from, to] = /OBJECTID >= (\d+) AND OBJECTID <= (\d+)/.exec(p.where);
    const hits = [...ids, ...extra].filter((id) => id >= +from && id <= +to && !dropFromPages.has(id));
    return reply({
      type: 'FeatureCollection',
      features: hits.slice(0, limit).map((id) => ({ type: 'Feature', geometry: null, properties: { OBJECTID: id } })),
      ...(hits.length > limit ? { properties: { exceededTransferLimit: true } } : {}),
    });
  };
  return { fetch, requests };
}

const client = (fetch, options) => createArcgisClient({ fetch, retryDelayMs: 1, ...options });

async function readAll(arcgis, options) {
  const seen = [];
  const result = await arcgis.readLayer(LAYER, {
    ...options,
    onPage: async (rows) => seen.push(...rows.map((r) => r.properties.OBJECTID)),
  });
  return { ...result, seen: seen.sort((a, b) => a - b) };
}

test('reads every record once, across gaps in the ids', async () => {
  const ids = Array.from({ length: 57 }, (_, i) => i * 3 + 1);
  const { fetch } = fakeLayer(ids);
  const r = await readAll(client(fetch), { pageSize: 10 });
  assert.deepEqual(r.seen, ids);
  assert.equal(r.expected, 57);
  assert.equal(r.read, 57);
  assert.deepEqual(r.vanished, []);
});

test('splits a page the server cut short', async () => {
  const ids = Array.from({ length: 40 }, (_, i) => i + 1);
  const { fetch } = fakeLayer(ids, { limit: 7 });
  const r = await readAll(client(fetch), { pageSize: 20 });
  assert.deepEqual(r.seen, ids);
});

test('reports records that disappear, after asking twice', async () => {
  const { fetch, requests } = fakeLayer([1, 2, 3, 4], { dropFromPages: new Set([3]) });
  const r = await readAll(client(fetch), { pageSize: 4 });
  assert.deepEqual(r.seen, [1, 2, 4]);
  assert.deepEqual(r.vanished, [3]);
  assert.equal(requests.filter((q) => /OBJECTID >= 3 AND OBJECTID <= 3/.test(q.where)).length, 1);
});

test('ignores records added after the ids were listed', async () => {
  const { fetch } = fakeLayer([1, 2, 5], { extra: [3] });
  const r = await readAll(client(fetch));
  assert.deepEqual(r.seen, [1, 2, 5]);
  assert.equal(r.read, 3);
});

test('an empty layer reads as empty', async () => {
  const fetch = async () => reply({ objectIdFieldName: 'OBJECTID', objectIds: null });
  const r = await readAll(client(fetch));
  assert.equal(r.expected, 0);
});

test('page handling never overlaps although downloads do', async () => {
  const { fetch } = fakeLayer(Array.from({ length: 30 }, (_, i) => i + 1));
  let active = 0;
  let most = 0;
  await client(fetch).readLayer(LAYER, {
    pageSize: 3,
    concurrency: 5,
    onPage: async () => {
      active += 1;
      most = Math.max(most, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
    },
  });
  assert.equal(most, 1);
});

test('stops when a page cannot be handled', async () => {
  const { fetch, requests } = fakeLayer(Array.from({ length: 100 }, (_, i) => i + 1));
  await assert.rejects(
    client(fetch).readLayer(LAYER, {
      pageSize: 1,
      concurrency: 2,
      onPage: async () => { throw new Error('database gone'); },
    }),
    /database gone/
  );
  assert.ok(requests.length < 10);
});

test('retries server errors, bad replies and lost connections', async () => {
  const answers = [
    () => reply('busy', { status: 503 }),
    () => reply('<html>oops</html>'),
    () => reply({ error: { code: 500, message: 'Error performing query' } }),
    () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }); },
    () => reply({ name: 'Claims' }),
  ];
  let calls = 0;
  const fetch = async () => answers[calls++]();
  assert.equal((await client(fetch).describe(LAYER)).name, 'Claims');
  assert.equal(calls, 5);
});

test('gives up after the last retry, and at once on a bad request', async () => {
  let calls = 0;
  const failing = (code) => async () => { calls += 1; return reply({ error: { code, message: 'no' } }); };
  await assert.rejects(client(failing(500), { retries: 2 }).describe(LAYER), /500 no/);
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(client(failing(400)).describe(LAYER), /400 no/);
  assert.equal(calls, 1);
});

test('finds a layer by name and refuses an ambiguous one', async () => {
  const fetch = async () => reply({ layers: [{ id: 4, name: 'Utah Points' }, { id: 5, name: 'Utah Per Section' }] });
  assert.equal(await client(fetch).findLayer('https://x.test/S/MapServer', /points/i), 'https://x.test/S/MapServer/4');
  await assert.rejects(client(fetch).findLayer('https://x.test/S/MapServer', /utah/i), /2 layers match/);
});

test('only ever calls a layer address or its query operation', async () => {
  const { fetch, requests } = fakeLayer([1, 2, 3]);
  const arcgis = client(fetch);
  await readAll(arcgis);
  assert.deepEqual([...new Set(requests.map((q) => q.url))], [LAYER + '/query']);
  assert.deepEqual(Object.keys(arcgis).sort(), ['count', 'describe', 'describeIds', 'features', 'findLayer', 'objectIds', 'readLayer']);
});

test('refuses any address that is not a service, layer or query', async () => {
  let calls = 0;
  const arcgis = client(async () => { calls += 1; return reply({ features: [] }); });
  for (const url of [LAYER + '/deleteFeatures', LAYER + '/applyEdits?x=', LAYER + '#x', 'http://example.test/MapServer/0']) {
    await assert.rejects(arcgis.features(url, { where: '1=1' }), /not a layer or query address/);
    await assert.rejects(arcgis.describe(url), /not a layer or query address/);
  }
  assert.equal(calls, 0);
});

test('refuses an id list that was cut short', async () => {
  const fetch = async () => reply({ objectIdFieldName: 'OBJECTID', objectIds: [1, 2], exceededTransferLimit: true });
  await assert.rejects(readAll(client(fetch)), /cut short/);
});

test('a record too large to send is read simplified, and only that one', async () => {
  const { fetch, requests } = fakeLayer([1, 2, 3, 4]);
  const flaky = async (url, options) => {
    const p = Object.fromEntries(options.body);
    const [, from, to] = /OBJECTID >= (\d+) AND OBJECTID <= (\d+)/.exec(p.where) || [];
    if (from <= 3 && to >= 3 && !p.maxAllowableOffset) return reply('too large', { status: 500 });
    return fetch(url, options);
  };
  const r = await readAll(client(flaky, { retries: 1 }), { pageSize: 2, fallbackOffset: 0.00001 });
  assert.deepEqual([r.seen, r.read, r.simplified], [[1, 2, 3, 4], 4, [3]]);
  assert.equal(requests.filter((q) => q.maxAllowableOffset).length, 1);
  await assert.rejects(readAll(client(flaky, { retries: 1 }), { pageSize: 2 }), /500/);
});

test('a passing "not found" is tried again only when asked for', async () => {
  let n = 0;
  const flaky = async () => { n += 1; return new Response(JSON.stringify(n < 3 ? { error: { code: 404, message: 'Layer not found' } } : { count: 7 })); };
  await assert.rejects(client(flaky).count(LAYER), /Layer not found/);
  n = 0;
  assert.equal(await client(flaky, { retryNotFound: true }).count(LAYER), 7);
});
