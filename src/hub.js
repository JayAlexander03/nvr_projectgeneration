// Read-only client for the download address of an ArcGIS Hub open data site.
//
// Hub prepares a copy of a layer on request: the first answer says it is being
// made, and later answers give the address of the file. This module can only
// ask for such a copy and fetch it.
'use strict';

const DOWNLOAD_URL = /^https:\/\/hub\.arcgis\.com\/api\/download\/v1\/items\/[0-9a-f]{32}\/geojson$/;
// Where Hub keeps its files. An address in a reply is data, so it is checked before it is followed.
const FILE_HOSTS = /(^|\.)(arcgis\.com|amazonaws\.com)$/;
const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_REDIRECTS = 5;

class HubError extends Error {
  constructor(message, { retryable = false } = {}) {
    super(message);
    this.name = 'HubError';
    this.retryable = retryable;
  }
}

function safeAddress(address, base) {
  let url;
  try {
    url = new URL(address, base);
  } catch {
    throw new HubError('ArcGIS Hub gave an address that cannot be read');
  }
  if (url.protocol !== 'https:' || url.username || url.port || !FILE_HOSTS.test(url.hostname)) {
    throw new HubError('ArcGIS Hub pointed to an address that is not allowed: ' + url.protocol + '//' + url.host);
  }
  return url.href;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function createHubClient({
  fetch: fetchFn = globalThis.fetch,
  sleep = wait,
  now = Date.now,
  retries = 4,
  retryDelayMs = 2000,
  pollMs = 10000,
  timeoutMs = 120000,
  maxBytes = 300 * 1024 * 1024, // the whole layer is about 34 MB
} = {}) {
  async function withRetries(ask) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await ask();
      } catch (err) {
        // A dropped connection or a timeout is not a HubError.
        if ((err instanceof HubError && !err.retryable) || attempt >= retries) {
          throw err instanceof HubError ? err : new HubError('ArcGIS Hub: ' + ((err.cause && err.cause.code) || err.message));
        }
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  }

  async function open(address) {
    let url = safeAddress(address);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      const response = await fetchFn(url, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      if (response.status < 300 || response.status >= 400) return response;
      url = safeAddress(response.headers.get('location'), url);
    }
    throw new HubError('ArcGIS Hub: too many redirects');
  }

  function stopUnlessOk(response) {
    if (response.ok) return;
    throw new HubError('ArcGIS Hub: HTTP ' + response.status, { retryable: RETRY_CODES.has(response.status) });
  }

  // The size is counted while reading: the length Hub states is of the packed file.
  async function readText(response) {
    const chunks = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > maxBytes) throw new HubError('ArcGIS Hub: the file is larger than ' + Math.round(maxBytes / 1048576) + ' MB');
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  const askStatus = (address) => withRetries(async () => {
    const response = await open(address);
    stopUnlessOk(response);
    const text = await readText(response);
    try {
      return JSON.parse(text);
    } catch {
      throw new HubError('ArcGIS Hub: the reply was not JSON', { retryable: true });
    }
  });

  const fetchFile = (address) => withRetries(async () => {
    const response = await open(address);
    stopUnlessOk(response);
    const date = new Date(response.headers.get('last-modified') || NaN);
    if (Number.isNaN(date.getTime())) throw new HubError('ArcGIS Hub does not say how old its copy is');
    const text = await readText(response);
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      throw new HubError('ArcGIS Hub: the file was cut short', { retryable: true });
    }
    if (!body || body.type !== 'FeatureCollection' || !Array.isArray(body.features)) {
      throw new HubError('ArcGIS Hub: the file holds no features');
    }
    return { features: body.features, date };
  });

  // Returns { features, date }: `date` is when Hub made the copy. Without `where`
  // Hub hands out the copy it has, however old; with a filter it has not seen it
  // makes a new one. `onWait(records)` is called between questions, with the
  // number of records Hub says it is copying once it knows.
  async function download(url, { where, waitMs = 10 * 60 * 1000, onWait = async () => {} } = {}) {
    if (!DOWNLOAD_URL.test(url)) throw new HubError(url + ': not an ArcGIS Hub download address');
    const address = url + '?' + new URLSearchParams({
      layers: '0', redirect: 'false', spatialRefId: '4326', ...(where ? { where } : {}),
    });
    const until = now() + waitMs;
    let listed;
    for (;;) {
      const reply = await askStatus(address);
      if (Number.isInteger(reply.recordCount)) listed = Math.max(listed ?? 0, reply.recordCount);
      if (reply.resultUrl) {
        const file = await fetchFile(reply.resultUrl);
        if (file.features.length < (listed ?? 0)) {
          throw new HubError('ArcGIS Hub: the file holds ' + file.features.length + ' of the ' + listed + ' records listed');
        }
        return file;
      }
      if (reply.error || /fail|error/i.test(reply.status || '')) {
        throw new HubError('ArcGIS Hub could not make a copy: ' + (reply.message || reply.status || 'no reason given'));
      }
      if (now() + pollMs > until) {
        throw new HubError('ArcGIS Hub was still preparing the copy after ' + Math.round(waitMs / 60000) + ' minutes');
      }
      await onWait(listed);
      await sleep(pollMs);
    }
  }

  return { download };
}

module.exports = { createHubClient, HubError };
