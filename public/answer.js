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

const number = new Intl.NumberFormat('en-US');
const claims = (n) => number.format(n) + (n === 1 ? ' claim' : ' claims');
const listed = (list, word) => (list.length > 1 ? list.slice(0, -1).join(', ') + ' ' + word + ' ' + list.at(-1) : list[0] ?? '');

// Samples that count only beside other evidence, by the settings of the Rules page (`roles`), in the one wording for ground that has
// nothing else: 'only stream sediment or concentrates'. Empty where no kind of sample is set so.
const SAMPLES = { rock: 'rock samples', soil: 'soil samples', sediment: 'stream sediment', concentrate: 'concentrates' };
export function onlySupport(roles) {
  const kinds = Object.keys(SAMPLES).filter((m) => roles[m] === 'support').map((m) => SAMPLES[m]);
  return kinds.length === 0 ? '' : 'only ' + listed(kinds, 'or');
}

// The room for claims of the ground clicked (`ground`, from openGround), then of its block where that holds more. `room`: of the block,
// or null where no full claim fits in it; `least`: the room the map asks for.
export function roomText({ ground: { free, partly }, where, room, isPartly = false, least }) {
  const here = free === 0 && partly === 0 ? 'No full claim fits on the likely open ground of this ' + where
    : 'About ' + (free > 0 ? claims(free) + (partly > 0 ? ' on free ground and ' + number.format(partly) + ' beside the claims there' : '') : claims(partly) + ' beside those there') + ' in this ' + where;
  const around = 'the ' + (isPartly ? 'partly claimed' : 'likely open') + ' ground around it with the same evidence';
  if (room === null) return here + '. Its block, ' + around + ', has no room for a full claim either, so the map leaves it out.';
  // Free and partly claimed ground are blocks of their own.
  if (room <= (isPartly ? partly : free)) return here + (room >= least ? '.' : free > 0 && partly > 0 ? '. They count as two blocks, each too small for the map to show now.' : ', too few for the map to show now.');
  return here + '. Its block, ' + around + ', has room for about ' + number.format(room) + (room < least ? ', fewer than the map shows now.' : '.');
}

// What Ranked ground leaves without a colour, for its key. `close`: ranked by closeness, where evidence plays no part. `near`: how near
// new claims evidence must lie, 4 touching to 1 up to 5 km, or 0. `top`: only ground with every kind of evidence. `carried`: also samples
// that only support. `shut`: also ground that is not open or has too little room, which then has white lines.
const AWAY = { 4: 'not touching new claims', 3: 'over 1 km from new claims', 2: 'over 2.5 km from new claims', 1: 'over 5 km from new claims' };
export function notColoured({ close = false, near = 0, least, top = false, carried = false, shut = false }) {
  const evidence = top ? 'without every kind of evidence' : carried ? 'no evidence' : 'no evidence that counts';
  const why = close ? [AWAY[1]] : [evidence, ...(near ? [AWAY[near]] : [])];
  if (close || !shut) why.push(least > 1 ? 'room for fewer than ' + number.format(least) + ' claims' : 'no room for a claim');
  return 'Not coloured: ' + listed(close || !shut ? ['not likely open', ...why] : why, 'or');
}

// The reasons to look at the plat before a claim is made on an outline, in one line.
export const platLine = (reasons) => 'May not be open, check the Master Title Plat: ' + reasons.join('; ') + '.';

// Who manages the surface, by the code of the land map.
export const AGENCIES = {
  BLM: 'Bureau of Land Management', USFS: 'Forest Service', PVT: 'Private', UND: 'Undetermined', ST: 'State',
  NPS: 'National Park Service', FWS: 'Fish and Wildlife Service', BIA: 'Bureau of Indian Affairs',
  DOD: 'Department of Defense', LG: 'Local government', USBR: 'Bureau of Reclamation',
  USACE: 'Army Corps of Engineers', DOE: 'Department of Energy', OTHFE: 'Other federal',
};

// The answer about the ground in words, so that its colour says nothing the words do not. `tone`: yes, maybe or no.
//   state       of openGround
//   kinds       how many kinds of evidence, 0 for samples that only support, null for none
//   doubt       what may close it that the figures leave out: 'closed' for withdrawals and the plat, 'minerals' where no federal ones are shown
//   isNamed     claims name this ground that BLM draws elsewhere
//   hasRoom     its block holds a full claim
//   holding     'lease' or 'sale' for a mineral that is not staked
export function verdict({ holding = null, state, kinds, doubt = null, isNamed = false, hasRoom = true, where = 'here' }) {
  if (holding) return { tone: 'no', text: 'not staked, but ' + (holding === 'sale' ? 'sold' : 'leased') };
  if (state === 'none') return { tone: 'no', text: 'nothing likely open ' + where };
  const taken = state === 'little' ? 'too little open ground for a full claim'
    : state === 'partly' ? 'partly claimed' + (isNamed ? ', and the rest may be claimed too' : '')
    : isNamed ? 'may be claimed' : hasRoom ? null : 'no room for a full claim';
  if (doubt) return { tone: 'maybe', text: 'may not be open' + (doubt === 'minerals' ? ', as no federal minerals are shown' : '') + (taken ? '; ' + taken : '') };
  if (taken) return { tone: 'maybe', text: taken };
  return kinds ? { tone: 'yes', text: 'likely open' } : { tone: 'maybe', text: 'likely open, but ' + (kinds === 0 ? 'the evidence is weak' : 'no evidence that counts') };
}

// The settings of Ranked ground in one line, which stands over them while they are folded: every choice, usual or not.
const NEAR = { 4: 'touching new claims', 3: 'within 1 km of new claims', 2: 'within 2.5 km of new claims', 1: 'within 5 km of new claims' };
const lastDays = (days) => 'last ' + (days === 365 ? '12 months' : days + ' days');
export const settingsText = ({ rank, near, days }) => (rank === 'close' ? 'By closeness to claims of the ' + lastDays(days)
  : 'By evidence, ' + (NEAR[near] ?? 'near new claims or not') + ', ' + lastDays(days));

// How far new claims lie, in words.
export const far = (metres) => (metres < 50 ? 'touching' : metres < 1000 ? Math.round(metres / 10) * 10 + ' m away' : (metres / 1000).toFixed(1) + ' km away');

// The nearest new staking, from the ground the answer speaks of: `part` 'free' or 'partly', or null where nothing is open. The other
// part is named only where it lies nearer, so that the report and the list of best blocks give one distance for one block.
//   near    { metres, claims, parts: { free, partly } } of the period, or undefined for none within 5 km
export function stakingText({ near, part = null, days, whole = null }) {
  const when = ', entered in the ' + lastDays(days);
  const from = whole ? ' (from the whole ' + whole + ')' : '';
  const many = (n) => { const c = Math.max(1, Math.round(n)); return number.format(c) + (c === 1 ? ' claim' : ' claims') + ' within 5 km'; };
  if (!near) return 'None within 5 km in the ' + lastDays(days) + '.';
  const other = part && near.parts?.[part === 'free' ? 'partly' : 'free'];
  const own = part && near.parts ? near.parts[part] ?? null : near;
  const ground = part === 'free' ? 'partly claimed ground' : 'ground free of claims';
  const nearer = other && (!own || (other.metres < own.metres && far(other.metres) !== far(own.metres)));
  return (own ? far(own.metres) + from : 'over 5 km away' + from).replace(/^./, (a) => a.toUpperCase()) + (nearer ? '; ' + far(other.metres) + (other.metres < 50 ? ' the ' : ' from the ') + ground + ' here' : '') + '; ' + many((own ?? other).claims) + when + '.';
}
