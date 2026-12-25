// Read-only client for ScienceBase, where the USGS publishes its yearly mineral figures.
'use strict';

const crypto = require('node:crypto');

const HOME = 'https://www.sciencebase.gov/catalog/';
const PARENT = '5c8c03e4e4b0938824529f7d'; // the National Minerals Information Center
const LIST = HOME + 'items?parentId=' + PARENT + '&q=' + encodeURIComponent('"Mineral Commodity Summaries"') + '&format=json&max=100&fields=title';
const TITLE = /^(?:U\.S\. Geological Survey )?Mineral Commodity Summaries (\d{4}) Data Release/;
const FILE = /^MCS(\d{4})_Commodities_Data\.csv$/;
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

  // The newest yearly release and the address of its file. An address in a reply is data: only the item's own file is followed.
  async function latest() {
    const { items } = await json(LIST);
    const releases = (Array.isArray(items) ? items : []).map((i) => ({ id: i.id, year: Number(TITLE.exec(i.title)?.[1]) }))
      .filter((r) => r.year && ITEM_ID.test(r.id)).sort((a, b) => b.year - a.year);
    if (releases.length === 0) throw fail('no Mineral Commodity Summaries release was found');
    const { id, year } = releases[0];
    const item = await json(HOME + 'item/' + id + '?format=json');
    const file = (item.files ?? []).find((f) => Number(FILE.exec(f.name)?.[1]) === year);
    if (!file) throw fail('the release of ' + year + ' has no file MCS' + year + '_Commodities_Data.csv. The USGS may have changed its layout');
    if (typeof file.url !== 'string' || !file.url.startsWith(HOME + 'file/get/' + id + '?')) throw fail('the file of ' + year + ' lies at an address that is not allowed');
    const md5 = file.checksum?.type === 'MD5' ? String(file.checksum.value).toLowerCase() : '';
    if (!/^[0-9a-f]{32}$/.test(md5)) throw fail('the file of ' + year + ' has no checksum');
    return { year, title: item.title, url: HOME + 'item/' + id, fileUrl: file.url, md5, uploadedAt: file.dateUploaded ?? null };
  }

  async function download(release) {
    const bytes = await read(release.fileUrl);
    if (crypto.createHash('md5').update(bytes).digest('hex') !== release.md5) throw fail('the file did not arrive whole');
    return bytes;
  }

  return { latest, download };
}

module.exports = { createScienceBase };
