// The ranking of the Companies page: which stakers its choices leave, in what order, and the same for a spreadsheet. No imports, so the tests can read it.

export const TIERS = { large: 'Large tracked company', tracked: 'Tracked company', untracked: 'Untracked', private: 'Private Individuals' };

// What the research file was not sure of, in a word, until the owner has saved the company; else null.
export function doubtOf({ reviewStatus, identityNote }) {
  if (reviewStatus !== 'provisional' || !identityNote) return null;
  return /^unverified/.test(identityNote) ? 'unverified' : /^probable/.test(identityNote) ? 'probable' : /^not[ _]found/.test(identityNote) ? 'not found' : null;
}

export const SHOWS = {
  all: () => true,
  tracked: (s) => Boolean(s.companyId) && s.tier !== 'untracked',
  review: (s) => s.reviewStatus === 'provisional',
  doubt: (s) => doubtOf(s) !== null,
  untracked: (s) => !s.companyId && !s.ruled,
};

// Each heading: the way it sorts first, and its value. What has no value comes last either way.
const TIER_ORDER = ['large', 'tracked', 'untracked'];
export const SORTS = {
  name: { first: 'asc', of: (s) => s.name.toLowerCase() },
  tier: { first: 'asc', of: (s) => TIER_ORDER.indexOf(s.tier) },
  cap: { first: 'desc', of: (s) => s.marketCapUsd ?? null },
  recent: { first: 'desc', of: (s) => s.recent },
  alt: { first: 'desc', of: (s) => s.alt },
  open: { first: 'desc', of: (s) => s.open },
};
function comparing(sort, dir) {
  const { of } = SORTS[sort];
  const turn = dir === 'asc' ? 1 : -1;
  return (a, b) => {
    const [x, y] = [of(a), of(b)];
    if (x === null || y === null) return (x === null) - (y === null) || b.open - a.open || a.name.localeCompare(b.name);
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * turn || b.recent - a.recent || b.open - a.open || a.name.localeCompare(b.name);
  };
}

// The stakers the choices leave. Each has its place among all stakers, whatever is shown or looked for and whichever way it is sorted;
// by name or tier there is no place to speak of.
export function rankStakers(stakers, { sort, dir, show, find }) {
  const place = new Map();
  if (SORTS[sort].first === 'desc') [...stakers].sort(comparing(sort, 'desc')).forEach((s, i) => { if (SORTS[sort].of(s) !== null) place.set(s.key, i + 1); });
  const needle = find.trim().toUpperCase();
  return [...stakers].sort(comparing(sort, dir))
    .filter((s) => SHOWS[show](s) && (!needle || s.name.toUpperCase().includes(needle) || (s.ticker || '').toUpperCase().includes(needle)))
    .map((s) => ({ ...s, rank: place.get(s.key) ?? null }));
}

// A name that starts like a formula would run in a spreadsheet: a quote before it keeps it text.
const cell = (value) => {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(value) ? "'" + value : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
};
const periodText = (days) => (days === 365 ? '12 months' : days + ' days');
// Every row the choices leave, and Private Individuals as the last line.
export function stakersCsv(data, ranked) {
  const head = ['Rank', 'Staker', 'Tier', 'Ticker', 'Exchange', 'Market capitalization, US$', 'Figure read on', 'New claims, ' + periodText(data.days), 'New claims, ' + periodText(data.altDays), 'Active claims', 'Checked by you', 'In doubt'];
  const rows = ranked.map((s) => [s.rank, s.name, TIERS[s.tier], s.ticker, s.exchange ?? (s.companyId && s.isPrivate && !s.ticker ? 'Private' : null), s.marketCapUsd, s.marketCapAsof, s.recent, s.alt, s.open,
    s.companyId ? (s.reviewStatus === 'provisional' ? 'not yet' : 'yes') : s.ruled ? 'yes, no parent company' : null, doubtOf(s)]);
  const last = ['outside the ranking', data.private.name, 'Names hidden by BLM', null, null, null, null, data.private.recent, data.private.alt, data.private.open, null, null];
  return '\ufeff' + [head, ...rows, last].map((line) => line.map(cell).join(',')).join('\r\n') + '\r\n';
}
