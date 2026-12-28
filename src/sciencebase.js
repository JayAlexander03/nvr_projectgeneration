// Read-only client for ScienceBase, where the USGS publishes its yearly mineral figures and its list of deposits.
'use strict';

const crypto = require('node:crypto');

const HOME = 'https://www.sciencebase.gov/catalog/';
const PARENT = '5c8c03e4e4b0938824529f7d'; // the National Minerals Information Center
const LIST = HOME + 'items?parentId=' + PARENT + '&q=' + encodeURIComponent('"Mineral Commodity Summaries"') + '&format=json&max=100&fields=title';
const TITLE = /^(?:U\.S\. Geological Survey )?Mineral Commodity Summaries (\d{4}) Data Release/;
const FILE = /^MCS(\d{4})_Commodities_Data\.csv$/;
// Critical Mineral Deposits of the United States: later versions replace the files of the same item.
const DEPOSITS = '6464de5bd34ec179a83d9e6c';
const DEPOSITS_FILE = /^critical_mineral_deposits_v(\d+(?:\.\d+)?)\.zip$/;
// Geochemistry of the Earth Mapping Resources Initiative: a new version replaces the files of the same item.
const EARTH_MRI = '601963c6d34edf5c66f0d0e5';
const EARTH_MRI_FILE = 'EMRI_Data.csv';
const ITEM_ID = /^[0-9a-f]{24}$/;
const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message, retryable = false) => Object.assign(new Error('ScienceBase: ' + message), { stated: true, retryable });

function createScienceBase({ fetch: fetchFn = globalThis.fetch, sleep = wait, retries = 3, retryDelayMs = 2000, timeoutMs = 120000, maxBytes = 50 * 1024 * 1024 } = {}) {
  async function read(url) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) throw fail('HTTP ' + response.status, RETRY_CODES.has(response.status));
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > maxBytes) throw fail('the file is larger than ' + Math.round(maxBytes / 1048576) + ' MB');
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      } catch (err) {
        if ((err.stated && !err.retryable) || attempt >= retries) throw err.stated ? err : fail((err.cause && err.cause.code) || err.message);
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  }

  async function json(url) {
    try {
      return JSON.parse((await read(url)).toString('utf8'));
    } catch (err) {
      throw err instanceof SyntaxError ? fail('the reply was not JSON') : err;
    }
  }

  // An address in a reply is data: only the item's own file is followed.
  function checked(id, file, what) {
    if (typeof file.url !== 'string' || !file.url.startsWith(HOME + 'file/get/' + id + '?')) throw fail(what + ' lies at an address that is not allowed');
    const md5 = file.checksum?.type === 'MD5' ? String(file.checksum.value).toLowerCase() : '';
    if (!/^[0-9a-f]{32}$/.test(md5)) throw fail(what + ' has no checksum');
    return { fileUrl: file.url, md5 };
  }

  // The newest yearly release and the address of its file.
  async function latest() {
    const { items } = await json(LIST);
    const releases = (Array.isArray(items) ? items : []).map((i) => ({ id: i.id, year: Number(TITLE.exec(i.title)?.[1]) }))
      .filter((r) => r.year && ITEM_ID.test(r.id)).sort((a, b) => b.year - a.year);
    if (releases.length === 0) throw fail('no Mineral Commodity Summaries release was found');
    const { id, year } = releases[0];
    const item = await json(HOME + 'item/' + id + '?format=json');
    const file = (item.files ?? []).find((f) => Number(FILE.exec(f.name)?.[1]) === year);
    if (!file) throw fail('the release of ' + year + ' has no file MCS' + year + '_Commodities_Data.csv. The USGS may have changed its layout');
    return { year, title: item.title, url: HOME + 'item/' + id, ...checked(id, file, 'the file of ' + year), uploadedAt: file.dateUploaded ?? null };
  }

  async function deposits() {
    const item = await json(HOME + 'item/' + DEPOSITS + '?format=json');
    const found = (item.files ?? []).map((file) => ({ file, version: DEPOSITS_FILE.exec(file.name)?.[1] })).filter((f) => f.version).sort((a, b) => b.version - a.version)[0];
    if (!found) throw fail('the list of deposits has no file critical_mineral_deposits_v….zip. The USGS may have changed its layout');
    return { version: found.version, ...checked(DEPOSITS, found.file, 'the list of deposits') };
  }

  async function earthMri() {
    const item = await json(HOME + 'item/' + EARTH_MRI + '?format=json');
    const file = (item.files ?? []).find((f) => f.name === EARTH_MRI_FILE);
    if (!file) throw fail('Earth MRI has no file ' + EARTH_MRI_FILE + '. The USGS may have changed its layout');
    return { version: /ver(?:sion|\.)? ?(\d+(?:\.\d+)?)/i.exec(item.title + ' ' + (item.citation ?? ''))?.[1] ?? null, ...checked(EARTH_MRI, file, 'the Earth MRI table') };
  }

  // Any file of any item, by its name.
  async function file(itemId, name) {
    const found = ((await json(HOME + 'item/' + itemId + '?format=json')).files ?? []).find((f) => f.name === name);
    if (!found) throw fail('there is no file ' + name + '. The USGS may have changed its layout');
    return checked(itemId, found, name);
  }

  async function download(release) {
    const bytes = await read(release.fileUrl);
    if (crypto.createHash('md5').update(bytes).digest('hex') !== release.md5) throw fail('the file did not arrive whole');
    return bytes;
  }

  return { latest, deposits, earthMri, file, download };
}

module.exports = { createScienceBase };
