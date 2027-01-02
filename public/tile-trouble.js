// Keeps which parts of the map could not be read, and says what is missing. No imports, so the tests can read it.

// Without these, ground that is claimed or closed looks open, so one failed tile is told and named. In the order they are told.
const WARNS = {
  claims: 'claims', 'placed-claims': 'claims', 'claim-density': 'claims per township', withdrawals: 'withdrawals',
  designations: 'closed areas', 'named-areas': 'closed areas', 'plat-check': 'ground that may not be open', candidates: 'your saved candidates',
};
const MANY = 3; // of the other layers: one or two tiles of them mislead nobody

// `onChange` is called with the text to show, or null.
export function createTileTrouble(onChange) {
  const failed = new Map(); // source -> the tiles of it that failed and are still in view, each with its place { z, x, y }
  let told = null;
  const text = () => {
    const named = [...new Set(Object.keys(WARNS).filter((source) => failed.has(source)).map((source) => WARNS[source]))];
    const size = (list) => list.reduce((n, [, tiles]) => n + tiles.size, 0);
    const others = size([...failed].filter(([source]) => !(source in WARNS)));
    const hint = size([...failed]) >= MANY ? ' Is the database running? See Data health.' : '';
    if (named.length > 0) {
      const list = named.length > 1 ? named.slice(0, -1).join(', ') + ' and ' + named.at(-1) : named[0];
      return 'Part of the map could not be read: ' + list + '.' + (named.some((n) => n !== WARNS.candidates) ? ' Ground there can look open.' : '') + hint;
    }
    return others >= MANY ? 'Some map data could not be read.' + hint : null;
  };
  const tell = () => { const now = text(); if (now !== told) { told = now; onChange(now); } };
  return {
    failed(source, tile, place = null) {
      if (!failed.has(source)) failed.set(source, new Map());
      failed.get(source).set(tile, place);
      tell();
    },
    // Read after all, or no longer in view.
    gone(source, tile) {
      const tiles = failed.get(source);
      if (!tiles?.delete(tile)) return;
      if (tiles.size === 0) failed.delete(source);
      tell();
    },
    // To ask for them again: [source, places].
    missing: () => [...failed].map(([source, tiles]) => [source, [...tiles.values()]]),
  };
}
