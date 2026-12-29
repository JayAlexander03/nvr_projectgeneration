// Coordinates as people write them: '40.7, -116.1', '40°42'30"N 116°06'15"W', 'N40 42.5 W116 6.25'. Latitude first, unless the
// letters or the size of the numbers say otherwise. A longitude without a sign or a letter is west, as in this part of the world.
const DEGREE = /[°º˚]|\bDEG(?:REES?)?\b/g;
const MINUTE = /['′’‘]|\bMIN(?:UTES?)?\b/g;
const SECOND = /["″”“]|\bSEC(?:ONDS?)?\b/g;
// The covered states with a margin. Two bare numbers that lie elsewhere are the name of a claim, such as 7-14.
const isInWest = ({ lon, lat }) => lat > 30 && lat < 50 && lon > -126 && lon < -100;
const isLetter = (t) => /[NSEW]/.test(t);
const isNorth = (l) => l === 'N' || l === 'S';

// Degrees, minutes and seconds of one half, or NaN.
function valueOf(numbers) {
  const [d, m = '0', s = '0'] = numbers;
  if (numbers.length === 0 || numbers.length > 3 || !(Number(m) >= 0 && Number(m) < 60 && Number(s) >= 0 && Number(s) < 60)) return NaN;
  return (Math.abs(Number(d)) + Number(m) / 60 + Number(s) / 3600) * (d.startsWith('-') ? -1 : 1);
}

// The tokens of the two halves: each has its letter on the same side, or they part at the comma, at the second degree sign, or in the middle.
function halvesOf(tokens) {
  const at = (i, skip = 0) => [tokens.slice(0, i), tokens.slice(i + skip)];
  const letters = tokens.flatMap((t, i) => (isLetter(t) ? [i] : []));
  if (letters.length > 2) return null;
  if (letters.length === 2) return at(letters[0] === 0 ? letters[1] : letters[0] + 1);
  const comma = tokens.findIndex((t) => /[,;/]/.test(t));
  if (comma >= 0) return at(comma, 1);
  if (letters.length === 1) return null;
  const degrees = tokens.flatMap((t, i) => (t === '°' ? [i] : []));
  if (degrees.length === 2) return at(degrees[1] - 1);
  const numbers = tokens.filter((t) => t !== '°');
  return numbers.length % 2 === 0 ? [numbers.slice(0, numbers.length / 2), numbers.slice(numbers.length / 2)] : null;
}

// { lon, lat }, { wrong: true } where they are coordinates, but not of a place in the West; or null where the text is something else.
export function readCoordinates(text) {
  let said = String(text ?? '').toUpperCase().trim().replace(/^[([]|[)\]]$/g, '').replace(/[−–]/g, '-').replace(/''|′′|’’/g, '"')
    .replace(/\b(NORTH|SOUTH|EAST|WEST)\b/g, (w) => w[0]);
  const isNamed = /\b(LATITUDE|LONGITUDE|LAT|LONG?)\b/.test(said);
  said = said.replace(/\b(LATITUDE|LONGITUDE|LAT|LONG?)\b[.:=]?/g, ' ').replace(DEGREE, '°');
  const isMarked = isNamed || said.includes('°');
  said = said.replace(SECOND, ' ').replace(MINUTE, ' ');
  // '40-42-30N 116-06-15W'; but bare whole numbers with a hyphen are a name.
  if (/\d-\d/.test(said)) {
    if (!/[NSEW]/.test(said) && !isMarked) return null;
    said = said.replace(/(\d)-(?=\d)/g, '$1 ');
  }
  if (/[^0-9NSEW°.,;+\-\s/]/.test(said)) return null;
  const tokens = said.match(/[NSEW]|[+-]?\d+(?:\.\d+)?|[°,;/]/g) ?? [];
  // Nothing may be left over, such as a lone sign.
  if (tokens.join('') !== said.replace(/\s/g, '')) return null;
  const halves = halvesOf(tokens);
  if (!halves) return null;
  const [first, second] = halves.map((half) => ({ letter: half.find(isLetter) ?? null, numbers: half.filter((t) => /\d/.test(t)), others: half.filter((t) => /[,;/]/.test(t)).length }));
  const all = [...first.numbers, ...second.numbers];
  if (first.numbers.length === 0 || second.numbers.length === 0 || all.length > 6 || first.others + second.others > 1) return null;
  if (first.letter && second.letter && isNorth(first.letter) === isNorth(second.letter)) return null;
  const hasLetter = Boolean(first.letter || second.letter);
  if (!isMarked && all.length > 2 && !hasLetter) return null;
  // '33N 53E' is a township, and so is '40.5N 62W'.
  if (!isMarked && first.letter && second.letter && all.length === 2 && all.every((n) => /^\d+(\.50*)?$/.test(n))) return null;

  const [a, b] = [first, second].map(({ letter, numbers }) => { const n = valueOf(numbers); return letter === 'S' || letter === 'W' ? -Math.abs(n) : n; });
  if (Number.isNaN(a) || Number.isNaN(b)) return isMarked || hasLetter ? { wrong: true } : null;
  const isSwapped = first.letter ? !isNorth(first.letter) : second.letter ? isNorth(second.letter) : Math.abs(a) > 90;
  let [lat, lon] = isSwapped ? [b, a] : [a, b];
  if (lon > 0 && first.letter !== 'E' && second.letter !== 'E') lon = -lon;
  if (isInWest({ lon, lat })) return { lon, lat };
  return isMarked ? { wrong: true } : null;
}
