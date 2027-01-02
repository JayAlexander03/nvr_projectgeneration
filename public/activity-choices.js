// The choices of the Activity page, and which of them outlast a visit. The period, the order and the number of rows are remembered. What
// leaves rows out (the kind of activity, a holder, a state, a commodity, the smallest staking, the text searched for) is not, so no news stays
// hidden by a choice of weeks ago. Such filters come back only on the way back from another page, or when the page is loaded again, that same day.

export const USUAL = { kind: 'all', days: '30', holder: '', state: '', commodity: '', least: '5', rows: '25', sort: 'date', dir: 'desc' };
const LASTING = ['days', 'rows', 'sort', 'dir'];
const OFFERED = { days: ['7', '30', '90'], holder: ['unknown', 'inferred', 'named', 'differs'], least: ['1', '5', '10', '20', '50'], sort: ['date', 'activity', 'company', 'claims'] }; // to a link

const pick = (from, keys) => Object.fromEntries(keys.filter((key) => typeof from?.[key] === 'string').map((key) => [key, from[key]]));
export const isFilter = (key) => key in USUAL && !LASTING.includes(key);

export const lasting = (choices) => pick(choices, LASTING);
export const forToday = (choices, today) => ({ ...pick(choices, [...Object.keys(USUAL), 'q']), today });

// How the page starts. `kept`: what the browser remembers; `left`: what this entry of the browser's history had, if it was left before;
// `link`: the question in the address, as URLSearchParams. `isLeft`: as it was left, so the link has been answered before.
export function startOf({ kept, left, link, today }) {
  if (left?.today === today) return { ...USUAL, q: '', ...pick(left, [...Object.keys(USUAL), 'q']), isLeft: true };
  if ([...link.keys()].length === 0) return { ...USUAL, ...lasting(kept), q: '', isLeft: false };
  const asked = Object.entries(OFFERED).filter(([key, values]) => values.includes(link.get(key))).map(([key]) => [key, link.get(key)]);
  return { ...USUAL, ...Object.fromEntries(asked), q: (link.get('q') ?? '').slice(0, 100), isLeft: false };
}
