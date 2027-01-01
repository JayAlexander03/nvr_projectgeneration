// The active claims of a place, one line per holder. No imports, so the tests can read it.

// Private people are no holder of their own beside a company: the line is that of the company and says how many are shared. Claims of
// several names of one company are one line; those of two companies together are a line of the two.
export function byHolder(claims) {
  const groups = new Map();
  for (const c of claims) {
    const named = c.holders.filter((h) => !h.masked);
    const owners = new Map();
    for (const h of named.length > 0 ? named : c.holders) {
      const key = h.masked ? 'masked' : h.companyId ? 'c' + h.companyId : 'n' + (h.norm ?? h.name);
      if (!owners.has(key)) owners.set(key, { key, name: h.name, company: h.company ?? null, companyId: h.companyId ?? null, norm: h.norm ?? null, masked: h.masked, spelled: new Set() });
      owners.get(key).spelled.add(h.name);
    }
    const id = [...owners.keys()].sort().join(' + ');
    const g = groups.get(id) ?? { owners: [...owners.values()], claims: [], shared: 0, sharedWith: null, inferred: 0, byOwner: 0, placed: 0, here: 0 };
    for (const o of g.owners) for (const name of owners.get(o.key).spelled) o.spelled.add(name);
    const hidden = named.length > 0 ? c.holders.find((h) => h.masked) : null;
    if (hidden) { g.shared += 1; g.sharedWith = hidden.name; }
    if (c.holders.some((h) => h.inferred)) g.inferred += 1;
    if (c.holders.some((h) => h.byOwner)) g.byOwner += 1;
    if (c.basis) g.placed += 1;
    if (c.at_point) g.here += 1;
    g.claims.push(c);
    groups.set(id, g);
  }
  const nameOf = (o) => (o.spelled.size > 1 && o.company ? o.company : o.name);
  return [...groups.values()].map((g) => {
    const days = g.claims.map((c) => c.location_date).filter(Boolean).sort();
    return { ...g, owners: g.owners.map((o) => ({ ...o, name: nameOf(o), spelled: o.spelled.size > 1 ? [...o.spelled].sort() : [] })), from: days[0] ?? null, to: days.at(-1) ?? null, undated: g.claims.length - days.length };
  }).sort((a, b) => b.claims.length - a.claims.length || (a.owners.length === 0) - (b.owners.length === 0) || a.owners.map((o) => o.name).join().localeCompare(b.owners.map((o) => o.name).join()));
}

// Who they are, in a few words for a heading, with its doubts: 'BIG GOLD CORP (inferred)', '2 holders and private people'.
// BLM hides who private people are, so they are never counted.
export function holdersText(groups) {
  const names = new Map(groups.flatMap((g) => g.owners.filter((o) => !o.masked).map((o) => [o.key, o.name])));
  const named = groups.filter((g) => g.owners.some((o) => !o.masked));
  const [claims, inferred] = [named.reduce((n, g) => n + g.claims.length, 0), named.reduce((n, g) => n + g.inferred, 0)];
  const doubt = inferred === 0 ? null : inferred === claims ? 'inferred' : names.size === 1 ? 'partly inferred' : 'some inferred';
  const known = names.size === 0 ? null : names.size === 1 ? [...names.values()][0] + (doubt ? ' (' + doubt + ')' : '') : names.size + ' holders' + (doubt ? ', ' + doubt : '');
  const hidden = groups.some((g) => g.shared > 0 || g.owners.some((o) => o.masked)) ? 'private people' : null;
  const unknown = groups.some((g) => g.owners.length === 0) ? (known || hidden ? 'some not known' : 'holder not known') : null;
  const parts = [known, hidden, unknown].filter(Boolean);
  return parts.length < 3 ? parts.join(' and ') : parts[0] + ', ' + parts[1] + ' and ' + parts[2];
}
