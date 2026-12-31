// Pieces of a table shared by the pages: a row that unfolds, and a list that starts short. No imports, so the tests can read it.

// A row with an arrow, and under it a second one it unfolds to. `cellsOf(arrow)` gives the cells, `fill(box)` what is under them, asked
// for when it is first in sight and at each unfolding. `keep`: links and buttons in the row that do not unfold it.
export function unfoldingRow(el, { id, className = '', label, columns, open = false, cellsOf, fill, onTurn = () => {}, keep = 'a' }) {
  const box = el('div', { className: 'unfolded' });
  const under = el('tr', { className: 'more', id: 'more-' + id, hidden: !open }, el('td', { colspan: columns }, box));
  const arrow = el('button', { type: 'button', className: 'fold', 'aria-expanded': String(open), 'aria-controls': 'more-' + id, 'aria-label': label }, el('span', { 'aria-hidden': 'true' }, '▸'));
  const row = el('tr', { className: ('row ' + className).trim() }, ...cellsOf(arrow));
  row.addEventListener('click', (event) => {
    // A click that ends the marking of text is none; the arrow always answers.
    if (event.target.closest(keep) || (!event.target.closest('.fold') && String(getSelection()))) return;
    const now = under.hidden;
    under.hidden = !now;
    arrow.setAttribute('aria-expanded', String(now));
    if (now) fill(box);
    onTurn(now);
  });
  if (open) fill(box);
  return [row, under];
}

// The first rows of a table, and a button that shows the others. `table(rows)` draws it.
export function shortTable(el, table, rows, first, all) {
  // One or two more are shown at once: a button would take as much room.
  if (rows.length <= first + 2) return [table(rows)];
  const shown = table(rows.slice(0, first));
  const button = el('button', { type: 'button', className: 'plain show-all' }, all);
  button.addEventListener('click', () => {
    const next = rows[first];
    shown.querySelector('tbody').append(...rows.slice(first));
    button.remove();
    next.tabIndex = -1;
    next.focus({ preventScroll: true });
  });
  return [shown, button];
}
