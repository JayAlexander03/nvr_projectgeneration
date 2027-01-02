// Which layers each view of the Explorer offers, and which of them are ticked at first. The names are those of GROUPS in
// explorer.js and of the tick boxes in explorer.html.

// The layers each view offers: those that belong to what it shows. 'geophysics' stands for the pictures. The view of
// active claims and land managers ('') offers them all, for a mix of one's own.
export const COMMON = ['claims', 'candidates', 'grid', 'background']; // in every view, and ticked for all of them at once
export const CLOSURES = ['designations', 'withdrawals', 'plat-check'];
export const FOUND = ['minerals', 'deposits'];
export const OFFERS = {
  ranked: [...FOUND, 'samples', ...CLOSURES],
  staking: FOUND, // red is the newest claims there, so no closure
  falling: [...FOUND, ...CLOSURES],
  lands: ['surface', ...CLOSURES, 'open-withdrawals', 'estate', 'split'],
  rocks: ['faults', 'young-faults', 'samples', 'township-figure', 'assays', 'geophysics', ...FOUND, 'reports', 'potential', 'survey-places', 'districts'],
  past: FOUND,
  waste: [...FOUND, ...CLOSURES],
};
export const offers = (view, group) => COMMON.includes(group) || !Object.hasOwn(OFFERS, view) || OFFERS[view].includes(group);

const OFF_AT_FIRST = ['assays', 'reports', 'potential', 'survey-places', 'districts', 'estate', 'split', 'open-withdrawals', 'young-faults', 'township-figure'];
// Until the geologist ticks or unticks them. Some are on in one view and off in another.
export const isOnAtFirst = (view, group) => (['faults', 'samples'].includes(group) ? view === 'rocks'
  : group === 'designations' ? !['ranked', 'falling', 'waste'].includes(view) : !OFF_AT_FIRST.includes(group));

// The settings as they are until the geologist changes them, and which of them each view has. The commodity is a choice, not
// a setting, and has no usual one. `least` null stands for the room the ranking itself asks for; `near` 3 is up to 1 km.
export const USUAL = {
  rank: 'evidence', near: 3, days: 90, least: null, top: false, carried: false, shut: false, also: [], // ranked ground
  step: 90, operations: true, earlier: false, older: true, span: 1, year: null, who: null, type: '', tier: '', // recent staking
  fallingList: 'closed', fallingWhen: 'recent', fallingFree: false, // falling open
  onlyOpen: false, // open ground and lands
  years: 10, pastHidden: false, // closed claims by company
  wasteKind: '', wasteLeast: 0, wasteNear: false, wasteAll: false, // mine waste
  claimColour: 'kind', media: ['rock', 'soil', 'sediment'], strength: 60, // of the layers
};
export const SETTINGS = {
  ranked: ['rank', 'near', 'days', 'least', 'top', 'carried', 'shut', 'also', 'media'],
  staking: ['step', 'operations', 'earlier', 'older', 'span', 'year', 'who', 'type', 'tier'],
  falling: ['fallingList', 'fallingWhen', 'fallingFree', 'type', 'tier'],
  lands: ['onlyOpen'],
  rocks: ['media', 'strength'],
  past: ['years', 'pastHidden'],
  waste: ['wasteKind', 'wasteLeast', 'wasteNear', 'wasteAll'],
  '': ['media', 'strength'],
};

// How near to new claims evidence must lie, from what the browser kept: 4 touching to 1 up to 5 km, 0 anywhere. Until 1 January 2027
// 0 was the usual setting and was kept without being chosen, so a 0 without the mark is not taken for a choice.
export const MARK = 2; // kept with the settings from then on
export const nearOf = ({ near, mark }) => ([1, 2, 3, 4].includes(near) || (near === 0 && mark >= MARK) ? near : USUAL.near);

// The period of Ranked ground, `days`, and the length of a step of Recent staking, `step`, from what the browser kept. Until 2 January 2027
// one number held for both, so a step that was never kept starts as that number.
const PERIODS = [30, 90, 180, 365];
export const periodsOf = ({ days, step }) => {
  const own = (x, otherwise) => (PERIODS.includes(x) ? x : otherwise);
  return { days: own(days, USUAL.days), step: own(step, own(days, USUAL.step)) };
};

// Geochemistry is part of the Geology view, where it starts unfolded, and a layer like the rest elsewhere, where it starts folded: so
// the choice of the geologist is kept under one name for that view and another for the rest.
// The claims likewise start unfolded only in the view of active claims and land managers ('').
export const panelKey = (name, view) => ((name === 'geochemistry' && view !== 'rocks') || (name === 'claims' && view !== '') ? name + '-elsewhere' : name);

// Puts one view back: its settings, its ticks and picture, and the ticks every view shares. Gives the settings it touched.
export function backToUsual(state, view) {
  const keys = [...SETTINGS[view], 'claimColour'];
  for (const key of keys) state[key] = Array.isArray(USUAL[key]) ? [...USUAL[key]] : USUAL[key];
  for (const group of COMMON) delete state.layers[group];
  delete state.ticks[view || 'all'];
  delete state.overlays[view || 'all'];
  return keys;
}

// The ticks of each view and its geophysics picture, as kept in the browser. Before 29 December 2026 one set held for
// every view: each starts from that one. 'all' is the view of active claims and land managers.
export function ticksOf(saved) {
  if (saved.ticks) {
    const { split, ...ticks } = saved.ticks; // a view of its own until 29 December 2026, now a tick in Open ground and lands
    return { ticks, overlays: { ...saved.overlays } };
  }
  const before = Object.fromEntries(Object.entries(saved.layers ?? {}).filter(([group]) => !COMMON.includes(group)));
  // Mineral ownership would take the ground from what lands shows.
  const { estate, ...lands } = before;
  const stripes = typeof saved.stripes === 'boolean' ? { stripes: saved.stripes } : {};
  const overlay = typeof saved.overlay === 'string' ? saved.overlay : '';
  return {
    ticks: { ranked: { ...before }, staking: { ...before }, falling: { ...before, ...stripes }, lands, rocks: { ...before, ...stripes }, past: { ...before, ...stripes }, all: { ...before } },
    overlays: { rocks: overlay, all: overlay },
  };
}
