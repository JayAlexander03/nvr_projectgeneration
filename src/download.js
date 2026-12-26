// Downloads one file, whole or not at all: no redirects, a limit on its size, and a few tries when the server is busy.
'use strict';

const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_BYTES = 20 * 1024 * 1024;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `who` begins every message. Returns { read(url) -> Buffer, fail(message) -> Error }.
function createDownloader(who, { fetch: fetchFn = globalThis.fetch, sleep = wait, retries = 2, retryDelayMs = 2000, timeoutMs = 60000 } = {}) {
  const fail = (message, retryable = false) => Object.assign(new Error(who + ': ' + message), { stated: true, retryable });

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

  return { read, fail };
}

module.exports = { createDownloader };
