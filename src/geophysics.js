// Geophysics overlays: pictures of magnetic, gravity and radiometric maps, made once by scripts/load-geophysics.js
// and kept under data/geophysics. They are only looked at: nothing reads a value from them, and they rank nothing.
'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const DIR = path.join(__dirname, '..', 'data', 'geophysics');
const LIST = 'overlays.json';

// The classes of the Nevada pictures, each with its lowest value. The map of all states is coloured in
// the same ones, so one key serves both. Their levels differ: Nevada's reads about 27 nT lower (median; 21 to 64 along its border).
const MAGNETIC = [[null, '#0000ff'], [-400, '#0051ff'], [-300, '#007bff'], [-200, '#00a2ff'], [-175, '#00ccff'], [-150, '#00ecfc'], [-125, '#00f5e0'], [-100, '#00fcb9'],
  [-90, '#00ff8c'], [-80, '#00ff5e'], [-70, '#12ff2e'], [-60, '#2eff1f'], [-50, '#3bff0a'], [-40, '#59ff00'], [-30, '#77ff00'], [-25, '#95ff00'], [-20, '#bbff00'], [-15, '#e1ff00'],
  [-10, '#f0f000'], [-5, '#fae100'], [0, '#ffd000'], [5, '#ffbf00'], [10, '#ffb300'], [15, '#ffa200'], [20, '#ff9100'], [25, '#ff7b00'], [30, '#ff6a00'], [40, '#ff5500'],
  [50, '#ff3c00'], [60, '#ff1900'], [70, '#ff0814'], [80, '#ff001e'], [90, '#ff0033'], [100, '#ff0066'], [125, '#ff219f'], [150, '#ff45c4'], [175, '#ff66eb'], [200, '#ff85ff'],
  [300, '#ffa3ff'], [400, '#ffc2ff']];
const ISOSTATIC = [[-64, '#0000ff'], [-35, '#0080ff'], [-28, '#00ccff'], [-25, '#00f7da'], [-23, '#00ff84'], [-21, '#19ff29'], [-19, '#44ff00'], [-17, '#80ff00'], [-15, '#ccff00'],
  [-13, '#f5e900'], [-11, '#ffc800'], [-9, '#ffa600'], [-7, '#ff8400'], [-5, '#ff5e00'], [-3, '#ff2600'], [-1, '#ff031d'], [1, '#ff005e'], [3, '#ff42c0'], [7, '#ff82ff'], [11, '#ffc2ff']];
// Smooth between these: chosen so that each colour covers a like share of the eleven states.
const BOUGUER = [[-340, '#0000ff'], [-250, '#0080ff'], [-210, '#00f7da'], [-180, '#19ff29'], [-155, '#ccff00'], [-130, '#f5e900'], [-105, '#ffa600'], [-80, '#ff3c00'], [-45, '#ff005e'], [0, '#ff82ff'], [60, '#ffc2ff']];

// The radiometric maps, stops chosen the same way.
const STOPS = BOUGUER.map(([, hex]) => hex);
const radiometric = (values) => values.map((value, i) => [value, STOPS[i]]);
const POTASSIUM = radiometric([0, 0.5, 0.85, 1.15, 1.35, 1.5, 1.7, 1.9, 2.3, 2.9, 4]);
const THORIUM = radiometric([0, 2.2, 3.8, 5.3, 6.4, 7.3, 8.4, 9.8, 12, 17, 24]);
const URANIUM = radiometric([0, 0.6, 1.1, 1.5, 1.8, 2.05, 2.35, 2.7, 3.2, 4.2, 6]);

const USGS = '<a href="https://doi.org/10.5066/P970GDD5">USGS</a>';
const NBMG = '<a href="https://nbmg.unr.edu/">Nevada Bureau of Mines and Geology</a> (CC BY 4.0)';
const RADIOMETRIC = 'Radiometric: <a href="https://pubs.usgs.gov/of/2005/1413/">USGS</a>';
const SHALLOW = 'Cells of 2 km from flight lines mostly 5 km apart, 10 km in much of the northwest. Only the top 30 cm of ground: soil and gravel hide the rock below, and water reads low, often near zero. Bare spots have no data.';
const OVERLAYS = [
  { name: 'magnetic', title: 'Magnetic', unit: 'nT', colours: MAGNETIC, labels: ['Under -400', '0', '400 and more'], credit: 'Magnetic: ' + USGS + ', ' + NBMG,
    note: 'Cells of about 1 km, finer in Nevada. Nevada is another map and reads about 30 nT lower: do not compare colours across its border. Colours go up in uneven steps. Bare spots have no data.' },
  { name: 'gravity', title: 'Gravity (Bouguer)', unit: 'mGal', isSmooth: true, colours: BOUGUER, labels: ['-340', '-140', '60'], credit: 'Gravity: ' + USGS,
    note: 'Cells of about 3 km. Mostly shows how thick the crust is: compare places near each other, not states.' },
  { name: 'gravity-nv', state: 'NV', title: 'Gravity, Nevada only (isostatic)', unit: 'mGal', colours: ISOSTATIC, labels: ['-64', '-12', '15'], credit: 'Gravity: USGS, ' + NBMG,
    note: 'With the pull of the deep crust taken out, so basins (low) and ranges (high) stand out. Colours go up in uneven steps.' },
  { name: 'potassium', title: 'Potassium (radiometric)', unit: '%', isSmooth: true, colours: POTASSIUM, labels: ['0', '2', '4+'], credit: RADIOMETRIC, note: SHALLOW },
  { name: 'thorium', title: 'Thorium (radiometric)', unit: 'ppm', isSmooth: true, colours: THORIUM, labels: ['0', '12', '24+'], credit: RADIOMETRIC, note: SHALLOW },
  { name: 'uranium', title: 'Uranium (radiometric)', unit: 'ppm', isSmooth: true, colours: URANIUM, labels: ['0', '3', '6+'], credit: RADIOMETRIC, note: SHALLOW },
];

// The overlays that were made, in the order of the list; none when the script never ran.
async function readOverlays(dir = DIR) {
  let made;
  try {
    made = JSON.parse(await fs.readFile(path.join(dir, LIST), 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  return OVERLAYS.filter((o) => made[o.name]).map((o) => ({ ...o, ...made[o.name] }));
}

module.exports = { DIR, LIST, OVERLAYS, readOverlays };
