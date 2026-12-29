// What the answer about a piece of ground rests on, shared by the pages. No imports, so the tests can read it.

export const CLAIM_ACRES = 20.66; // a full lode claim, as in src/sync/targets.js

const claimsIn = (acres) => Math.floor(acres / CLAIM_ACRES + 1e-6);

// What the open ground clicked comes to, from its acres under no claim (`free`) and those left beside claims (`partly`):
//   none    nothing is open
//   little  open, but not enough for one full claim
//   partly  most of it, or all that would hold a claim, is only what claims leave
//   free    most of it is under no claim, and it holds a full claim
export function openGround({ free = 0, partly = 0 }) {
  const state = free + partly <= 0 ? 'none' : free + partly < CLAIM_ACRES ? 'little' : free < CLAIM_ACRES || partly > free ? 'partly' : 'free';
  return { state, free: claimsIn(free), partly: claimsIn(partly) };
}

// '2 of 3 kinds of evidence'. `most`: how many kinds there can be for the commodity; gold, for one, is not on the list of known deposits.
export const kindsText = (rank, most = 3) => (most < 3 ? rank + ' of ' + most + ' possible kinds of evidence' : rank + ' of 3 kinds of evidence');
// For a key: '1, 2 or 3 kinds of evidence'.
export const kindsUpTo = (most) => (most <= 1 ? '1 kind' : most === 2 ? '1 or 2 kinds' : '1, 2 or 3 kinds') + ' of evidence';

// Who manages the surface, by the code of the land map.
export const AGENCIES = {
  BLM: 'Bureau of Land Management', USFS: 'Forest Service', PVT: 'Private', UND: 'Undetermined', ST: 'State',
  NPS: 'National Park Service', FWS: 'Fish and Wildlife Service', BIA: 'Bureau of Indian Affairs',
  DOD: 'Department of Defense', LG: 'Local government', USBR: 'Bureau of Reclamation',
  USACE: 'Army Corps of Engineers', DOE: 'Department of Energy', OTHFE: 'Other federal',
};
