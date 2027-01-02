// The best blocks in view, in Ranked ground: up to twenty, the strongest evidence first, for whichever commodity is picked. The order comes
// from src/ranked.js, and what a run of blocks has in common, kinds of evidence and partly claimed or not, is said once above it. A block opened from the list brings the map to it, and the list stays as it was until the map is moved by hand.

import { kindsText } from '/answer.js';

const WAIT = 300; // ms after the last move

// How near the claims entered lately lie, in a few words.
const awayWords = (metres) => (metres < 950 ? Math.max(100, Math.round(metres / 100) * 100) + ' m' : (metres / 1000).toFixed(1) + ' km');
export const nearWords = (metres) => (metres === null ? 'no new claims within 5 km' : metres <= 50 ? 'touching new claims' : 'new claims ' + awayWords(metres) + ' away');
const nearShort = (metres) => (metres === null ? 'over 5 km' : metres <= 50 ? 'touching' : awayWords(metres));
const number = new Intl.NumberFormat('en-US');
const claimsText = (n) => number.format(n) + (n === 1 ? ' claim' : ' claims');
const period = (days) => (days === 365 ? '12 months' : days + ' days');
export const headingOf = (days) => 'New claims, ' + period(days);
// What a line says of new claims: how near they lie and, below, how many there are, so that a lone claim shows at once.
export const newClaims = ({ metres, claims }) => [nearShort(metres), ...(metres === null ? [] : [claimsText(claims)])];

// `question()`: what to ask for, without the box, or null where there is no list. `most()`: the most kinds of evidence the commodity can have.
// `weak()`: the name of ground that has only samples which support. `onAll()`: show the evidence far from new claims too.
export function createBest({ map, ask, el, swatch, question, most, weak, onOpen, onAll }) {
  const $ = (id) => document.getElementById(id);
  let timer = null;
  let turn = 0; // an answer that comes after a later question is dropped
  let asked = null; // the question of the list shown or under way
  let held = null; // the map as it was when a block was opened from the list
  let opened = null;

  const note = (...parts) => $('best-note').replaceChildren(...parts);

  function draw({ blocks, more }, { days, ring }) {
    const inList = $('best').contains(document.activeElement) ? document.activeElement.dataset.block : null;
    // The state is said once, at the top, where it is the same for all.
    const states = new Set(blocks.map((b) => /, ([A-Z]{2})$/.exec(b.name)?.[1]));
    const state = states.size === 1 ? [...states][0] : undefined;
    $('best-head').hidden = blocks.length === 0;
    const [block, near] = $('best-head').children;
    block.textContent = state ? 'Block, ' + state : 'Block';
    near.textContent = headingOf(days);
    near.title = 'How far the nearest claims entered in the last ' + period(days) + ' lie, and how many lie within 5 km of there';
    let above = null;
    $('best').replaceChildren(...blocks.flatMap((b) => {
      const alike = (b.rank === 0 ? weak().replace(/^o/, 'O') : kindsText(b.rank, most())) + (b.part === 'partly' ? ', partly claimed' : '');
      const heading = alike === above ? [] : [el('li', { className: 'alike' }, alike)];
      above = alike;
      const [away, many] = newClaims(b);
      const button = el('button', { type: 'button', className: 'plain', title: b.name + ': ' + alike.toLowerCase() + ', ' + nearWords(b.metres) + (many ? ', ' + many + ' within 5 km of there' : '') + ', room for ' + claimsText(b.room) },
        el('span', {}, swatch(b.rank, b.part), state ? b.name.slice(0, -(state.length + 2)) : b.name), el('span', {}, away, many && el('span', { className: 'many' }, many)), el('span', {}, number.format(b.room)));
      button.dataset.block = b.id;
      button.addEventListener('click', () => {
        held ??= { center: map.getCenter(), zoom: map.getZoom() };
        opened = b.id;
        mark();
        onOpen(b);
      });
      return [...heading, el('li', {}, button)];
    }));
    if (inList !== null) ([...$('best').querySelectorAll('button')].find((x) => x.dataset.block === inList) ?? $('rank')).focus();
    mark();
    if (held) return;
    if (blocks.length === 0 && ring > 0) {
      const all = el('button', { type: 'button', className: 'quiet' }, 'Show all evidence');
      all.addEventListener('click', onAll);
      note('No block near new claims in view.', all);
    } else note(blocks.length === 0 ? 'No block in view. Move the map, or ask for less.' : more ? 'The first ' + blocks.length + '. Zoom in for those of a smaller area.' : 'All there are in view.');
  }

  function mark() {
    for (const b of $('best').querySelectorAll('button')) { if (b.dataset.block === opened) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); }
    if (!held) return;
    const back = el('button', { type: 'button', className: 'quiet' }, 'Back to the map of this list');
    back.addEventListener('click', () => { const { center, zoom } = held; map.jumpTo({ center, zoom }); $('best').querySelector('button')?.focus(); });
    note('The list stays until you move the map.', back);
  }

  async function read() {
    const what = question();
    if (what === null) return;
    turn += 1;
    const mine = turn;
    const b = map.getBounds();
    try {
      const found = await ask('/api/explorer/best?' + new URLSearchParams({ ...what, box: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()].map((n) => n.toFixed(5)).join(',') }));
      if (mine === turn) draw(found, what);
    } catch (err) {
      if (mine !== turn) return;
      asked = null; // so that the next look asks again
      $('best').replaceChildren();
      $('best-head').hidden = true;
      note('The list could not be read: ' + err.message);
    }
  }
  function soon() {
    clearTimeout(timer);
    turn += 1; // what is on its way is of another map
    note('Looking for the best blocks.');
    timer = setTimeout(read, WAIT);
  }
  function release() { held = null; opened = null; }

  return {
    release,
    // After any change of the settings; the same question again changes nothing.
    refresh() {
      const what = question();
      $('best-box').hidden = what === null;
      const key = what && JSON.stringify(what);
      if (key === asked) return;
      asked = key;
      release();
      clearTimeout(timer);
      turn += 1;
      $('best').replaceChildren();
      $('best-head').hidden = true;
      if (what !== null) soon();
    },
    // `byHand`: the owner moved the map, not a link or a report that opened.
    moved(byHand) {
      if (question() === null || (held && !byHand)) return;
      release();
      soon();
    },
  };
}
