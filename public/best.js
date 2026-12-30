// The best blocks in view, in Ranked ground: up to twenty, the strongest evidence first, for whichever commodity is picked. The order comes
// from src/ranked.js. A block opened from the list brings the map to it, and the list stays as it was until the map is moved by hand.

import { kindsText } from '/answer.js';

const WAIT = 300; // ms after the last move

// How near the claims entered lately lie, in a few words.
export const nearWords = (metres) => (metres === null ? 'no new claims within 5 km' : metres <= 50 ? 'touching new claims' : 'new claims ' + (metres < 950 ? Math.max(100, Math.round(metres / 100) * 100) + ' m' : (metres / 1000).toFixed(1) + ' km') + ' away');

// `question()`: what to ask for, without the box, or null where there is no list. `most()`: the most kinds of evidence the commodity can have.
export function createBest({ map, ask, el, swatch, question, most, onOpen }) {
  const $ = (id) => document.getElementById(id);
  const count = (n) => new Intl.NumberFormat('en-US').format(n);
  let timer = null;
  let turn = 0; // an answer that comes after a later question is dropped
  let asked = null; // the question of the list shown or under way
  let held = null; // the map as it was when a block was opened from the list
  let opened = null;

  const note = (...parts) => $('best-note').replaceChildren(...parts);

  function draw({ blocks, more }) {
    const inList = $('best').contains(document.activeElement) ? document.activeElement.dataset.block : null;
    $('best').replaceChildren(...blocks.map((b) => {
      const button = el('button', { type: 'button', className: 'plain' },
        el('span', {}, swatch(b.rank, b.part), b.name), el('span', {}, count(b.room)),
        el('span', { className: 'about' }, [b.rank === 0 ? 'carried samples alone' : kindsText(b.rank, most()).replace(/ (possible )?kinds of evidence$/, ' kinds'), b.part === 'partly' ? 'partly claimed' : null, nearWords(b.metres)].filter(Boolean).join(', ')));
      button.dataset.block = b.id;
      button.addEventListener('click', () => {
        held ??= { center: map.getCenter(), zoom: map.getZoom() };
        opened = b.id;
        mark();
        onOpen(b);
      });
      return el('li', {}, button);
    }));
    if (inList !== null) ([...$('best').querySelectorAll('button')].find((x) => x.dataset.block === inList) ?? $('rank')).focus();
    mark();
    if (!held) note(blocks.length === 0 ? 'No block in view. Move the map, or ask for less.' : more ? 'The first ' + blocks.length + '. Zoom in for those of a smaller area.' : 'All there are in view.');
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
      if (mine === turn) draw(found);
    } catch (err) {
      if (mine !== turn) return;
      asked = null; // so that the next look asks again
      $('best').replaceChildren();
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
