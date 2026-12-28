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
  lands: ['surface', ...CLOSURES, 'open-withdrawals', 'estate'],
  rocks: ['faults', 'young-faults', 'samples', 'township-figure', 'assays', 'geophysics', ...FOUND, 'reports', 'potential', 'survey-places', 'districts'],
  past: FOUND,
  split: ['surface', 'estate'],
};
export const offers = (view, group) => COMMON.includes(group) || !Object.hasOwn(OFFERS, view) || OFFERS[view].includes(group);

const OFF_AT_FIRST = ['assays', 'reports', 'potential', 'survey-places', 'districts', 'estate', 'open-withdrawals', 'young-faults', 'township-figure'];
// Until the geologist ticks or unticks them. Some are on in one view and off in another.
export const isOnAtFirst = (view, group) => (['faults', 'samples'].includes(group) ? view === 'rocks'
  : group === 'surface' ? view !== 'split'
    : group === 'designations' ? !['ranked', 'falling'].includes(view) : !OFF_AT_FIRST.includes(group));

// The ticks of each view and its geophysics picture, as kept in the browser. Before 29 December 2026 one set held for
// every view: each starts from that one. 'all' is the view of active claims and land managers.
export function ticksOf(saved) {
  if (saved.ticks) return { ticks: { ...saved.ticks }, overlays: { ...saved.overlays } };
  const before = Object.fromEntries(Object.entries(saved.layers ?? {}).filter(([group]) => !COMMON.includes(group)));
  // Mineral ownership would take the ground from what lands and split show, and so would the managers in split.
  const { estate, ...lands } = before;
  const { surface, ...split } = lands;
  const stripes = typeof saved.stripes === 'boolean' ? { stripes: saved.stripes } : {};
  const overlay = typeof saved.overlay === 'string' ? saved.overlay : '';
  return {
    ticks: { ranked: { ...before }, staking: { ...before }, falling: { ...before, ...stripes }, lands, rocks: { ...before, ...stripes }, past: { ...before, ...stripes }, split, all: { ...before } },
    overlays: { rocks: overlay, all: overlay },
  };
}
