// Read-only client for ArcGIS REST layers.
//
// It can only ask for a layer's description and run /query. There is
// deliberately no way to reach an edit operation through this module.
'use strict';

const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);

// The only addresses this module will call: a service, a layer, or its query.
const READ_ONLY_URL = /^https:\/\/[^?#]+\/(MapServer|FeatureServer)(\/\d+(\/query)?)?$/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class ArcgisError extends Error {
  constructor(message, { code, retryable = false, retryAfterMs } = {}) {
    super(message);
    this.name = 'ArcgisError';
    this.code = code;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
  }
}

function createArcgisClient({
  fetch: fetchFn = globalThis.fetch,
  retries = 4,
  retryDelayMs = 1000,
  timeoutMs = 60000,
  followRedirects = true,
  retryNotFound = false, // some of BLM's services answer "Layer not found" at random
} = {}) {
  const isPassing = (code) => RETRY_CODES.has(code) || (retryNotFound && code === 404);
  async function requestOnce(url, params) {
    let response;
    let text;
    try {
      response = await fetchFn(url, {
        method: 'POST',
        body: new URLSearchParams({ f: 'json', ...params }),
        redirect: followRedirects ? 'follow' : 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      text = await response.text();
    } catch (err) {
      const reason = (err.cause && err.cause.code) || err.message;
      throw new ArcgisError(url + ': ' + reason, { retryable: true });
    }
    if (!response.ok) {
      const seconds = Number(response.headers.get('retry-after'));
      throw new ArcgisError(url + ': HTTP ' + response.status, {
        code: response.status,
        retryable: isPassing(response.status),
        retryAfterMs: seconds > 0 ? Math.min(seconds * 1000, 60000) : undefined,
      });
    }
    let body;
    try {
      body = JSON.parse(text);
    } catch {
      // Usually an HTML error page or a reply that was cut short.
      throw new ArcgisError(url + ': the reply was not JSON', { retryable: true });
    }
    // ArcGIS reports most failures inside a reply with status 200.
    if (body.error) {
      const { code, message, details } = body.error;
      throw new ArcgisError(
        url + ': ' + [code, message, ...(details || [])].filter(Boolean).join(' '),
        { code, retryable: isPassing(code) }
      );
    }
    return body;
  }

  async function request(url, params) {
    if (!READ_ONLY_URL.test(url)) throw new ArcgisError(url + ': not a layer or query address');
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await requestOnce(url, params);
      } catch (err) {
        if (!err.retryable || attempt >= retries) throw err;
        await sleep(err.retryAfterMs ?? retryDelayMs * 2 ** attempt);
      }
    }
  }

  const describe = (url) => request(url, {});
  const query = (layerUrl, params) => request(layerUrl + '/query', { where: '1=1', ...params });

  // Layer ids differ between services, so layers are found by name.
  async function findLayer(serviceUrl, namePattern) {
    const service = await describe(serviceUrl);
    const all = [...(service.layers || []), ...(service.tables || [])];
    const found = all.filter((layer) => namePattern.test(layer.name));
    if (found.length !== 1) {
      throw new ArcgisError(
        serviceUrl + ': ' + found.length + ' layers match ' + namePattern +
        ' (has: ' + all.map((layer) => layer.name).join(', ') + ')'
      );
    }
    return serviceUrl + '/' + found[0].id;
  }

  // `within` is a box in degrees, [west, south, east, north]: only what touches it is asked for.
  const inBox = (within) => (within ? { geometry: within.join(','), geometryType: 'esriGeometryEnvelope', inSR: '4326', spatialRel: 'esriSpatialRelIntersects' } : {});

  async function objectIds(layerUrl, where = '1=1', within) {
    const body = await query(layerUrl, { where, ...inBox(within), returnIdsOnly: 'true' });
    if (!Array.isArray(body.objectIds) && body.objectIds !== null) {
      throw new ArcgisError(layerUrl + ': no object id list in the reply');
    }
    if (body.exceededTransferLimit) {
      throw new ArcgisError(layerUrl + ': the object id list was cut short');
    }
    return {
      idField: body.objectIdFieldName,
      ids: Array.from(new Set(body.objectIds || [])).sort((a, b) => a - b),
    };
  }

  const idFields = new Map();
  async function describeIds(layerUrl) {
    if (!idFields.has(layerUrl)) {
      const layer = await describe(layerUrl);
      const field = layer.objectIdField ||
        ((layer.fields || []).find((f) => f.type === 'esriFieldTypeOID') || {}).name;
      if (!field) throw new ArcgisError(layerUrl + ': no object id field');
      idFields.set(layerUrl, field);
    }
    return { idField: idFields.get(layerUrl) };
  }

  async function count(layerUrl, where = '1=1', within) {
    const body = await query(layerUrl, { where, ...inBox(within), returnCountOnly: 'true' });
    if (!Number.isInteger(body.count)) throw new ArcgisError(layerUrl + ': no count in the reply');
    return body.count;
  }

  // Features as GeoJSON in EPSG:4326. `partial` means the server cut the reply.
  async function features(layerUrl, {
    where, within, fields = ['*'], returnGeometry = true, geometryPrecision, maxAllowableOffset, plainTable = false,
  }) {
    // Some servers refuse GeoJSON for a table without shapes.
    if (plainTable) {
      const body = await query(layerUrl, { f: 'json', where, outFields: fields.join(','), returnGeometry: 'false' });
      if (!Array.isArray(body.features)) throw new ArcgisError(layerUrl + ': no rows in the reply');
      return { features: body.features.map((row) => ({ properties: row.attributes, geometry: null })), partial: Boolean(body.exceededTransferLimit) };
    }
    const body = await query(layerUrl, {
      f: 'geojson',
      where,
      ...inBox(within),
      outFields: fields.join(','),
      outSR: '4326',
      returnGeometry: String(returnGeometry),
      ...(geometryPrecision === undefined ? {} : { geometryPrecision: String(geometryPrecision) }),
      ...(maxAllowableOffset === undefined ? {} : { maxAllowableOffset: String(maxAllowableOffset) }),
    });
    if (!Array.isArray(body.features)) {
      throw new ArcgisError(layerUrl + ': no features in the reply');
    }
    const partial = Boolean(
      body.exceededTransferLimit || (body.properties && body.properties.exceededTransferLimit)
    );
    return { features: body.features, partial };
  }

  // Reads a whole layer. The object ids are listed first and every page is
  // checked against that list, so a short reply cannot pass unnoticed.
  //
  // Some shapes are too large for a server to send. With `fallbackOffset`, in
  // degrees, such a record is asked for again simplified by that much, and its
  // id is listed in `simplified`.
  //
  // Returns { expected, read, vanished, simplified }: `vanished` holds the ids that were
  // listed but could not be read afterwards, normally because the source
  // changed while it was being read.
  //
  // Pages download in parallel, but `onPage` calls never overlap.
  async function readLayer(layerUrl, {
    where = '1=1',
    within,
    fields = ['*'],
    returnGeometry = true,
    plainTable = false,
    geometryPrecision,
    fallbackOffset,
    pageSize = 2000,
    concurrency = 4,
    onStart = async () => {},
    onPage,
  }) {
    const { idField, ids } = await objectIds(layerUrl, where, within);
    await onStart(ids.length);
    const wanted = fields.includes('*') || fields.includes(idField) ? fields : [idField, ...fields];
    const vanished = [];
    const simplified = [];
    let read = 0;
    let handling = Promise.resolve();
    const handle = (rows) => {
      const turn = handling.then(() => onPage(rows));
      handling = turn.catch(() => {}); // the caller of handle() sees the error
      return turn;
    };

    async function readIds(chunk, isRetry, offset) {
      const range = idField + ' >= ' + chunk[0] + ' AND ' + idField + ' <= ' + chunk[chunk.length - 1];
      const ask = () => features(layerUrl, {
        where: '(' + where + ') AND ' + range,
        within,
        fields: wanted,
        returnGeometry,
        plainTable,
        geometryPrecision,
        maxAllowableOffset: offset,
      });
      let reply;
      try {
        reply = await ask();
      } catch (err) {
        if (fallbackOffset === undefined || offset !== undefined) throw err;
        if (chunk.length === 1) {
          await readIds(chunk, isRetry, fallbackOffset);
          simplified.push(chunk[0]);
          return;
        }
        for (const id of chunk) await readIds([id], false);
        return;
      }
      if (reply.partial && chunk.length > 1) {
        const middle = Math.ceil(chunk.length / 2);
        await readIds(chunk.slice(0, middle), false);
        await readIds(chunk.slice(middle), false);
        return;
      }
      const missing = new Set(chunk);
      const rows = reply.features.filter((f) => missing.delete(f.properties[idField]));
      if (rows.length > 0) await handle(rows);
      read += rows.length;
      if (missing.size === 0) return;
      if (isRetry) vanished.push(...missing);
      else await readIds([...missing], true, offset);
    }

    const chunks = [];
    for (let i = 0; i < ids.length; i += pageSize) chunks.push(ids.slice(i, i + pageSize));
    let next = 0;
    let failed = false;
    async function worker() {
      while (next < chunks.length && !failed) {
        const chunk = chunks[next];
        next += 1;
        try {
          await readIds(chunk, false);
        } catch (err) {
          failed = true;
          throw err;
        }
      }
    }
    const results = await Promise.allSettled(
      Array.from({ length: Math.min(concurrency, chunks.length) }, worker)
    );
    const failure = results.find((r) => r.status === 'rejected');
    if (failure) throw failure.reason;
    return { expected: ids.length, read, vanished, simplified };
  }

  return { describe, describeIds, findLayer, count, objectIds, features, readLayer };
}

module.exports = { createArcgisClient, ArcgisError };
