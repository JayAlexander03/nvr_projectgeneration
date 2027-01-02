// The number of rows new since the owner last opened the Activity page, beside "Activity" in the bar of every page.
// That page says so with the event 'activity-seen'.
const link = document.querySelector('header.bar nav a[href="/activity.html"]');

function show(fresh) {
  if (!link) return;
  let badge = link.querySelector('.badge');
  if (!fresh) { if (badge) badge.remove(); link.removeAttribute('aria-label'); return; }
  if (!badge) { badge = document.createElement('span'); badge.className = 'badge'; link.append(' ', badge); }
  badge.textContent = fresh > 999 ? '999+' : String(fresh);
  link.setAttribute('aria-label', 'Activity, ' + fresh + ' new');
}

async function read() {
  try {
    const reply = await fetch('/api/activity/count');
    if (reply.ok) show((await reply.json()).fresh);
  } catch { /* the bar works without the number */ }
}

document.addEventListener('activity-seen', (event) => show(event.detail.fresh));
read();

// A line over every page when the app runs older code than is on the disk, and a mark beside "Data health" when something
// needs the owner. Smaller warnings stay on that page: see src/app-state.js.
const EVERY = 5 * 60 * 1000;
const health = document.querySelector('header.bar nav a[href="/data-health.html"]');

function warn({ updated, troubles }) {
  let line = document.getElementById('app-updated');
  if (!updated) line?.remove();
  else if (!line) {
    line = document.createElement('p');
    line.id = 'app-updated';
    line.setAttribute('role', 'status');
    line.textContent = 'The app was updated. Close its window and start it again, or parts of it will not work.';
    document.querySelector('header.bar').append(line);
  }
  if (!health) return;
  health.querySelector('.badge')?.remove();
  const text = 'Needs attention: ' + troubles.join(', ');
  if (troubles.length === 0) { health.removeAttribute('title'); health.removeAttribute('aria-label'); return; }
  const mark = document.createElement('span');
  mark.className = 'badge';
  mark.textContent = '!';
  health.append(' ', mark);
  health.title = text;
  health.setAttribute('aria-label', 'Data health. ' + text);
}

async function look() {
  try {
    const reply = await fetch('/api/state');
    // An app too old to know the question is older than this page.
    if (reply.ok) warn(await reply.json()); else if (reply.status === 404) warn({ updated: true, troubles: [] });
  } catch { /* the page itself says when the app does not answer */ }
}
look();
setInterval(look, EVERY);
