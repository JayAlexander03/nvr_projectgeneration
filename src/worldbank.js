// Read-only client for the monthly commodity prices of the World Bank (the Pink Sheet). It needs no account.
'use strict';

const { createDownloader } = require('./download');

const PAGE = 'https://www.worldbank.org/en/research/commodity-markets';
// The address of the file changes, so it is read from the page. An address in a reply is data: only this form is followed.
const FILE = /href="(https:\/\/thedocs\.worldbank\.org\/en\/doc\/[0-9a-f-]+\/related\/CMO-Historical-Data-Monthly\.xlsx)"/;

function createWorldBank(options) {
  const { read, fail } = createDownloader('World Bank', options);

  async function monthlyPrices() {
    const url = FILE.exec((await read(PAGE)).toString('utf8'))?.[1];
    if (!url) throw fail('its page has no link to the file of monthly prices. It may have changed its layout');
    return read(url);
  }

  return { monthlyPrices };
}

module.exports = { createWorldBank };
