// The link of a claim to its own page at BLM, which names its claimant. No imports, so the tests can read it.
// The app itself never reads that page: it opens in the geologist's browser, on a click.
export const blmClaimUrl = (serial) => 'https://reports.blm.gov/report.cfm?application=MLRS&report=134&sn=' + encodeURIComponent('"' + serial + '"');

// The serial number of a claim as that link. `text` in its place where the number is already named.
export const atBlm = (el, serial, text = serial + ' ↗') => el('a', {
  href: blmClaimUrl(serial), target: '_blank', rel: 'noopener noreferrer', className: 'at-blm', title: 'Open at BLM', 'aria-label': 'Open claim ' + serial + ' at BLM, in a new tab',
}, text);
