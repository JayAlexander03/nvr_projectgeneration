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
};
export const offers = (view, group) => COMMON.includes(group) || !Object.hasOwn(OFFERS, view) || OFFERS[view].includes(group);

const OFF_AT_FIRST = ['assays', 'reports', 'potential', 'survey-places', 'districts', 'estate', 'split', 'open-withdrawals', 'young-faults', 'township-figure'];
// Until the geologist ticks or unticks them. Some are on in one view and off in another.
export const isOnAtFirst = (view, group) => (['faults', 'samples'].includes(group) ? view === 'rocks'
  : group === 'designations' ? !['ranked', 'falling'].includes(view) : !OFF_AT_FIRST.includes(group));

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
