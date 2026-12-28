// Ground counted as open that a withdrawal may close, so that the Master Title Plat has to be checked.

// Whether the doubt touches this commodity: some withdrawals would leave the land open to metals anyway.
export const platDoubt = (effect, { isMetal, metalsDoubt }) => effect === 'closes' || (effect === 'closes_nonmetallic' && (!isMetal || Boolean(metalsDoubt)));

// Whether a withdrawal without an outline closes land to this commodity, or may (the server's rule: src/unmapped.js).
export const mayCloseTo = (w, { isMetal, metalsDoubt }) => w.effect === 'closes' || w.effect === 'undecided' || (w.effect === 'closes_nonmetallic' && (!isMetal || Boolean(metalsDoubt)));

// Cases with the same reason, as one: neighbouring parts of an old order often overlap. The share is the
// largest, so of several cases together it is the least they cover: `most` says so.
export function platGroups(cases) {
  const groups = new Map();
  for (const w of cases) {
    const g = groups.get(w.plat_note) ?? { why: w.plat_note, share: 0, cases: [] };
    g.share = Math.max(g.share, w.share ?? 0);
    g.cases.push(w.case_number.replace(/\s+/g, ' ').trim());
    groups.set(w.plat_note, g);
  }
  return [...groups.values()].map((g) => ({ ...g, most: g.cases.length > 1 && g.share < 0.995 ? 'at least ' : '' }));
}
