// The number of alerts not yet dismissed, beside "Alerts" in the bar of every page.
// A page that changes the number says so with the event 'alerts-changed'.
const link = document.querySelector('header.bar nav a[href="/alerts.html"]');

function show(open) {
  if (!link) return;
  let badge = link.querySelector('.badge');
  if (!open) { if (badge) badge.remove(); link.removeAttribute('aria-label'); return; }
  if (!badge) { badge = document.createElement('span'); badge.className = 'badge'; link.append(' ', badge); }
  badge.textContent = open > 999 ? '999+' : String(open);
  link.setAttribute('aria-label', 'Alerts, ' + open + ' not dismissed');
}

async function read() {
  try {
    const reply = await fetch('/api/alerts/count');
    if (reply.ok) show((await reply.json()).open);
  } catch { /* the bar works without the number */ }
}

document.addEventListener('alerts-changed', (event) => show(event.detail.open));
read();
