// Naming the holder of a staking's claims, for the row that unfolds on the Activity page: look one up at BLM, say who holds it, save.
// `tools`: el, atBlm, count, plural, long (a date in words), ask, save(body) and undo(naming).
// Said once wherever naming is offered: on the Companies page and above the form.
export const OPTIONAL = 'BLM\'s listing usually names the holder within weeks, so looking it up yourself is optional.';
const NAMED = (n) => (n.isPrivate ? 'a private individual' : n.name);

// What the owner named before: who, when, by which claim, what the listings say by now, and the way back.
export function namedLines({ el, atBlm, plural, count, long, undo }, named) {
  return named.map((n) => {
    const back = el('button', { type: 'button', className: 'plain undo' }, 'Undo');
    back.addEventListener('click', () => undo(n, back));
    const says = n.listed === 0 ? '' : n.differs > 0
      ? ' A listing now says otherwise for ' + (n.differs === n.claims ? (n.claims === 1 ? 'it' : 'all of them') : count(n.differs) + ' of them') + ': ' + n.listedAs.join('; ') + '. The listing counts.'
      : ' The listings confirm ' + (n.listed === n.claims ? (n.claims === 1 ? 'it' : 'all of them') : count(n.listed) + ' of them so far') + '.';
    return el('p', { className: n.differs > 0 ? 'named differs' : 'named' }, 'You named ', el('strong', {}, NAMED(n)), ' as the holder of ' + plural(n.claims, 'claim') + ' on ' + long(n.day) + ', from ',
      ...n.checked.flatMap((serial, i) => [i > 0 ? ' and ' : null, atBlm(el, serial)]), ' at BLM.' + says + ' ', back);
  });
}

export function namingPanel(tools, id, n) {
  const { el, atBlm, count, plural, long, ask, save } = tools;
  const box = el('div', { className: 'naming' }, ...namedLines(tools, n.named));
  if (n.claims === 0) return n.named.length > 0 ? box : null;

  const title = 'naming-' + id;
  const ticks = n.samples.map((c) => {
    const tick = el('input', { type: 'checkbox', value: c.serial });
    const link = atBlm(el, c.serial, 'Open ' + (c.name || c.serial) + ' at BLM ↗');
    link.addEventListener('click', () => { tick.checked = true; });
    return { tick, line: el('p', { className: 'sample' }, link, el('label', {}, tick, ' I looked it up')) };
  });
  const name = el('input', { type: 'text', list: title + '-names', autocomplete: 'off', maxlength: 300, placeholder: 'Claimant as BLM shows it' });
  const names = el('datalist', { id: title + '-names' });
  const hidden = el('input', { type: 'checkbox' });
  hidden.addEventListener('change', () => { name.disabled = hidden.checked; });
  const pick = (value, isPrivate = false) => { hidden.checked = isPrivate; name.disabled = isPrivate; if (!isPrivate) name.value = value; };
  let timer;
  name.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const typed = name.value;
      if (typed.trim().length < 2) return;
      try {
        const { names: found } = await ask('/api/claimants?q=' + encodeURIComponent(typed));
        if (name.value === typed) names.replaceChildren(...found.map((f) => el('option', { value: f.name }, f.company ?? '')));
      } catch { /* the name can still be typed in full */ }
    }, 200);
  });
  const rows = n.siblings.map((s) => ({ s, tick: el('input', { type: 'checkbox', checked: true }) }));
  const button = el('button', { type: 'submit' }, 'Save');
  const total = () => n.claims + rows.filter((r) => r.tick.checked).reduce((sum, r) => sum + r.s.n, 0);
  const tell = () => { button.textContent = 'Name ' + plural(total(), 'claim'); };
  for (const r of rows) r.tick.addEventListener('change', tell);
  tell();
  const said = el('p', { className: 'said', role: 'status' });

  const chips = (list) => list.map(({ text, value, isPrivate, title: about }) => { const b = el('button', { type: 'button', className: 'quiet', title: about }, text); b.addEventListener('click', () => { pick(value, isPrivate); (isPrivate ? hidden : name).focus(); }); return b; });
  const form = el('form', { 'aria-labelledby': title },
    el('h4', { id: title }, n.holder ? 'Is it ' + n.holder + '?' : 'Who holds ' + (n.claims === 1 ? 'this claim' : 'these ' + count(n.claims) + ' claims') + '?'),
    el('p', { className: 'note' }, OPTIONAL + ' ' + (n.holder ? 'The app inferred this name; no listing says so yet. ' : '') + 'Look ' + (ticks.length > 1 ? 'one or both' : 'it') + ' up at BLM and enter the claimant shown there.' + (n.claims > 1 ? ' The other claims of this staking take the same name, marked inferred.' : '')),
    ...ticks.map((t) => t.line),
    n.before.length > 0 ? el('p', { className: 'picks' }, 'Same holder as before? You named claims of this prefix near here: ', ...chips(n.before.map((b) => ({ text: b.isPrivate ? 'Private individual' : b.name, value: b.name, isPrivate: b.isPrivate, title: 'Named on ' + long(b.day) })))) : null,
    n.near.length > 0 ? el('p', { className: 'picks' }, 'Listed within 10 km, as a clue only: ', ...chips(n.near.map((b) => ({ text: b.name + ', ' + plural(b.claims, 'claim') + (b.sameName > 0 ? ' (' + count(b.sameName) + ' of this prefix)' : ''), value: b.name, title: b.company })))) : null,
    el('div', { className: 'who-holds' }, el('label', {}, 'Claimant ', name), names, el('label', { className: 'check' }, hidden, ' Private individual (BLM hides the name)')),
    rows.length > 0 ? el('fieldset', {}, el('legend', {}, 'Also name the other stakings of this prefix near here'),
      ...rows.map((r) => el('label', { className: 'check' }, r.tick, ' ' + plural(r.s.n, 'claim') + ', entered ' + (r.s.firstDay === r.s.lastDay ? long(r.s.lastDay) : long(r.s.firstDay) + ' to ' + long(r.s.lastDay))))) : null,
    button, said);
  if (n.holder) name.value = n.holder;
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const checked = ticks.filter((t) => t.tick.checked).map((t) => t.tick.value);
    const problem = checked.length === 0 ? 'Tick the claim you looked up at BLM.' : !hidden.checked && name.value.trim() === '' ? 'Enter the claimant as BLM shows it, or tick Private individual.' : null;
    said.className = 'said' + (problem ? ' bad' : '');
    said.textContent = problem ?? 'Saving. This can take up to a minute.';
    if (problem) return;
    button.disabled = true;
    try {
      await save({ activityIds: [id, ...rows.filter((r) => r.tick.checked).map((r) => r.s.id)], checked, ...(hidden.checked ? { isPrivate: true } : { name: name.value.trim() }) });
    } catch (err) { said.className = 'said bad'; said.textContent = err.message; button.disabled = false; }
  });
  for (const kind of ['input', 'change', 'click']) form.addEventListener(kind, () => { box.dataset.typed = 'yes'; });
  box.append(form);
  return box;
}
