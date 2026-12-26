// Read-only client for the monthly commodity prices of the World Bank (the Pink Sheet). It needs no account.
'use strict';

const PAGE = 'https://www.worldbank.org/en/research/commodity-markets';
// The address of the file changes, so it is read from the page. An address in a reply is data: only this form is followed.
const FILE = /href="(https:\/\/thedocs\.worldbank\.org\/en\/doc\/[0-9a-f-]+\/related\/CMO-Historical-Data-Monthly\.xlsx)"/;
const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_BYTES = 20 * 1024 * 1024;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message, retryable = false) => Object.assign(new Error('World Bank: ' + message), { stated: true, retryable });

function createWorldBank({ fetch: fetchFn = globalThis.fetch, sleep = wait, retries = 2, retryDelayMs = 2000, timeoutMs = 60000 } = {}) {
  async function read(url) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) throw fail('HTTP ' + response.status, RETRY_CODES.has(response.status));
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > MAX_BYTES) throw fail('the file is too large');
          chunks.push(chunk);
        }
        return Buffer.concat(chunks);
      } catch (err) {
        if ((err.stated && !err.retryable) || attempt >= retries) throw err.stated ? err : fail('no answer (' + (err.cause?.code ?? err.name) + ')');
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  }

  async function monthlyPrices() {
    const url = FILE.exec((await read(PAGE)).toString('utf8'))?.[1];
    if (!url) throw fail('its page has no link to the file of monthly prices. It may have changed its layout');
    return read(url);
  }

  return { monthlyPrices };
}

module.exports = { createWorldBank };
