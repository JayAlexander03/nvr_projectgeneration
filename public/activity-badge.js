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
