// The choices that narrow the claims of Recent staking and Falling open: ?type=, ?tier= and ?company= or ?name=.
'use strict';

const TIERS = ['large', 'tracked', 'untracked', 'private', 'none'];
const TYPES = { lode: ['lode'], placer: ['placer'], site: ['mill site', 'tunnel site'] };
const refuse = (message) => Object.assign(new Error(message), { status: 400 });

// `query` is Express's req.query. What is not asked for is null.
function readFilters(query) {
  const one = (name) => (typeof query[name] === 'string' && query[name] !== '' ? query[name] : null);
  const [type, tier, company, name] = ['type', 'tier', 'company', 'name'].map(one);
  if (type !== null && !Object.hasOwn(TYPES, type)) throw refuse('That is not a claim type.');
  if (tier !== null && !TIERS.includes(tier)) throw refuse('That is not a group of holders.');
  if (company !== null && !/^\d{1,9}$/.test(company)) throw refuse('That is not a company.');
  if (name !== null && (name.length > 300 || name.includes('\0') || company !== null)) throw refuse('That is not a claimant.');
  return { types: type === null ? null : TYPES[type], tier, company: company === null ? null : Number(company), name };
}

module.exports = { readFilters };
