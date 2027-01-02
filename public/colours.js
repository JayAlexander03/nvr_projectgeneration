// The colours of the map, once: the map layers, the keys in the panel and app.css (as --map-claim, --map-closed ...) all
// take them from here. The colours of the interface itself are in app.css.
//
// What a sign means, in every view:
//   dark stripes        likely open, and nothing else
//   red ground          closed; red words are a warning (dots of samples and young faults keep the red of printed maps).
//                       In Recent staking red is the newest claims, by the owner's choice: no closure is drawn there
//   gold stripes, or a dashed gold edge   may not be open: check the Master Title Plat
//   white lines through a colour   evidence, but the ground is not open
//   red or orange to blue or purple   from the newest claims to the oldest
//   clear blue ground   in Falling open: closed claims, and no active claim there now
//   pale colour of a manager       who manages the land, not whether it is open; solid: likely open
//   orange, brown, green, black and grey dots   in Mine waste: tailings, dumps, leach piles, slag and the rest; a ring: partly claimed
//   grey lines          townships and sections

export const COLOR = {
  paper: '#f3f1e9', ink: '#1c2018', grid: '#666b60',
  closed: '#b0281a', wsa: '#c2600a', withdrawn: '#5b2a86', check: '#b8860b', 'check-stripe': '#8f6400', opened: '#1e6b33',
  claim: '#0b4f9e', placer: '#9a6a00', site: '#5f6368', candidate: '#c2007a',
  large: '#0b4f9e', tracked: '#1f9fd0', untracked: '#b07a00', individual: '#8c2f5f',
  mineral: '#00798c', deposit: '#3fb8a5', leased: '#7a5230', undecided: '#787878', potential: '#8a4b08', survey: '#4a5568', 'young-fault': '#d4380d',
  tailings: '#e0700a', dump: '#6d4a33', leach: '#4c9a2a', slag: '#2b2b33', 'other-waste': '#858b94',
};
for (const [name, hex] of Object.entries(COLOR)) document.documentElement.style.setProperty('--map-' + name, hex);

export const rgbOf = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// A colour as it looks on the paper of the map: keys are drawn with it, so that they match the map in the dark theme too.
export function onPaper(hex, opacity = 1) {
  const tint = hex + Math.round(opacity * 255).toString(16).padStart(2, '0');
  return 'linear-gradient(' + tint + ',' + tint + '), ' + COLOR.paper;
}
// Stripes in a key, over the paper. They lean as on the map: at 45 down to the right (likely open), at -45 up to the right.
export const hatched = (color, turn = 45) => 'repeating-linear-gradient(' + turn + 'deg, ' + color + ' 0 1.5px, transparent 1.5px 5px), ' + COLOR.paper;
export const broken = (color) => 'repeating-linear-gradient(-45deg, ' + COLOR.paper + ' 0 1.5px, transparent 1.5px 7px), ' + hatched(color);
