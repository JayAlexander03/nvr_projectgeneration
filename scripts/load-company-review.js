// Loads the company review file as provisional companies, then works out the
// tier of every claim, and with it the closeness of ranked ground, again.
// Usage: npm run companies:load              docs/claimant-company-review.csv
//        npm run companies:load -- file.csv  another copy of the same file
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { connect, explain } = require('../src/db');
const { loadReviewFile } = require('../src/companies/review-file');
const { LOCK_KEY } = require('../src/sync/run');
const { markChanged } = require('../src/sync/scores');
const { followClaims, isBuilt } = require('../src/sync/targets');
const { syncStakingGroups } = require('../src/sync/staking-groups');
const { inTransaction } = require('../src/db');
const { syncClaimOwners } = require('../src/sync/claim-owners');

async function main() {
  const file = process.argv[2] || path.join(__dirname, '..', 'docs', 'claimant-company-review.csv');
  const db = await connect();
  try {
    const r = await loadReviewFile(db, fs.readFileSync(file, 'utf8'));
    console.log(r.companies + ' companies in the file: ' + r.added + ' added, ' + r.updated + ' updated, ' +
      r.kept + ' left as the owner set them, ' + r.dropped + ' the owner deleted. ' + r.claimantsLinked + ' claimants linked, ' + r.unlinked + ' no longer.');
    if (r.removed.length > 0) console.log('No longer proposed, removed: ' + r.removed.join(', '));
    if (r.movedFromOwner.length > 0) console.log('Claimants moved away from companies you saved, which stay as you set them: ' + r.movedFromOwner.join(', '));
    for (const [label, list] of [['Not among the claimants', r.namesNotFound], ['Named under two companies, first kept', r.repeated],
      ['Figure without a usable date', r.undated], ['Figure not understood', r.badFigures]]) {
      if (list.length > 0) console.log(label + ': ' + list.join(', '));
    }
    try {
      console.log((await syncClaimOwners(db)).message);
    } catch (err) {
      console.log('The companies are loaded, but the tiers were not worked out again (' + (explain(err) || err.message) +
        '). Run: npm run sync -- claim-owners staking targets');
      process.exitCode = 1;
      return;
    }
    try {
      await syncStakingGroups(db);
    } catch (err) {
      console.log('Recent staking was not grouped again (' + (explain(err) || err.message) + '). Run: npm run sync -- staking targets');
      process.exitCode = 1;
      return;
    }
    const followed = await inTransaction(db, async () => {
      if (!(await isBuilt(db)) || !(await db.query('SELECT pg_try_advisory_xact_lock($1) AS ok', [LOCK_KEY])).rows[0].ok) return false;
      await followClaims(db);
      await markChanged(db);
      return true;
    });
    console.log(followed ? 'The ranks follow the new tiers.' : 'The ranks were not worked out again: the ground was never ranked, or a sync is running. Run: npm run sync -- targets');
  } finally {
    await db.end();
  }
}

main().catch((err) => {
  console.error(explain(err) || err.message || err.code);
  process.exitCode = 1;
});
