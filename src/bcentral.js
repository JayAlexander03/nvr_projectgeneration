// Read-only client for the statistics service of the Central Bank of Chile.
//
// The bank wants the token in the address, so an address must never reach a message, a log or the database.
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const dotenv = require('dotenv');

const SERVICE = 'https://si3.bcentral.cl/SieteRestWS/SieteRestWS.ashx';
const ENV_FILE = path.join(__dirname, '..', '.env');
const RETRY_CODES = new Set([408, 429, 500, 502, 503, 504]);
const MAX_BYTES = 20 * 1024 * 1024;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const fail = (message, more = {}) => Object.assign(new Error('Central Bank of Chile: ' + message), { stated: true, ...more });

// Read from the file each time: a token renewed there is used without starting the app again.
function readToken({ file = ENV_FILE, env = process.env } = {}) {
  let written;
  try { written = dotenv.parse(fs.readFileSync(file)).BCCH_TOKEN; } catch { /* no such file */ }
  return (written ?? env.BCCH_TOKEN ?? '').trim() || null;
}

// When the file with the token was last changed.
function tokenFileAt(file = ENV_FILE) {
  try { return fs.statSync(file).mtime; } catch { return new Date(0); }
}

function createCentralBank({ token, fetch: fetchFn = globalThis.fetch, sleep = wait, retries = 3, retryDelayMs = 2000, pauseMs = 300, timeoutMs = 60000 } = {}) {
  async function read(url) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await fetchFn(url, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
        if (!response.ok) throw fail('HTTP ' + response.status, { retryable: RETRY_CODES.has(response.status) });
        const chunks = [];
        let size = 0;
        for await (const chunk of response.body) {
          size += chunk.length;
          if (size > MAX_BYTES) throw fail('the reply is too large');
          chunks.push(chunk);
        }
        try {
          return JSON.parse(Buffer.concat(chunks).toString('latin1'));
        } catch {
          throw fail('the reply was not understood', { retryable: true });
        }
      } catch (err) {
        // Only a code is passed on: the text of a network error can hold the address.
        if ((err.stated && !err.retryable) || attempt >= retries) throw err.stated ? err : fail('no answer (' + (err.cause?.code ?? err.name) + ')', { silent: true });
        await sleep(retryDelayMs * 2 ** attempt);
      }
    }
  }

  // The prices of one series from a day on (YYYY-MM-DD), oldest first. Days without a price are left out.
  async function prices(series, from) {
    if (!token) throw fail('no token is set', { refused: true });
    const reply = await read(SERVICE + '?' + new URLSearchParams({ token, function: 'GetSeries', timeseries: series, firstdate: from }));
    await sleep(pauseMs);
    if (reply?.Codigo === -5) throw fail('it does not accept the token. It is valid for a year: renew it in your account there and write it in the file .env', { refused: true });
    if (reply?.Codigo !== 0) throw fail('it answered with code ' + Number(reply?.Codigo) + ' for ' + series);
    if (reply.Series?.seriesId !== series || !Array.isArray(reply.Series.Obs)) throw fail('the reply is not of the series asked for, ' + series);
    const found = new Map();
    for (const { indexDateString, value, statusCode } of reply.Series.Obs) {
      if (statusCode === 'ND') continue;
      const [, day, month, year] = /^(\d{2})-(\d{2})-(\d{4})$/.exec(indexDateString) ?? [];
      const date = year + '-' + month + '-' + day;
      const number = /^\d+(\.\d+)?$/.test(value) ? Number(value) : NaN;
      if (statusCode !== 'OK' || Number.isNaN(Date.parse(date)) || !(number > 0)) throw fail('a price of ' + series + ' could not be read');
      found.set(date, number);
    }
    return [...found].map(([day, value]) => ({ day, value })).sort((a, b) => (a.day < b.day ? -1 : 1));
  }

  return { prices };
}

module.exports = { createCentralBank, readToken, tokenFileAt };
