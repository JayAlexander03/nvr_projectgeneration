// The syncs built so far, in the order they must run.
'use strict';

const { syncStates } = require('./states');
const { syncCounties } = require('./counties');
const { syncOpenClaims } = require('./open-claims');
const { SOURCES: LISTINGS, BLM_LAYERS, syncClaimants } = require('./claimants');
const { syncInferredOwners } = require('./inferred-owners');
const { syncClaimOwners } = require('./claim-owners');
const { syncGrid } = require('./grid');
const { syncSurface, syncDesignation, syncAreasByLaw, syncRivers } = require('./land-status');
const { syncWithdrawals } = require('./withdrawals');
const { syncClaimsOnGrid } = require('./claims-on-grid');
const { syncClosedClaims } = require('./closed-claims');
const { syncPastClaims, syncPastGround } = require('./past-claims');
const { syncOperations } = require('./operations');
const { syncActivity } = require('./activity');
const { syncChecks } = require('./checks');
const { syncMrds } = require('./mrds');
const { syncCandidates } = require('./candidates');
const { syncTargets } = require('./targets');
const { syncStakingGroups } = require('./staking-groups');
const { createHubClient } = require('../hub');
const { syncUsfsWithdrawals } = require('./usfs-withdrawals');
const { SOURCES: MINE_SOURCES, ONCE: MINES_ONCE, syncMines, syncMineRepeats } = require('./mines');
const { SOURCES: ESTATE_SOURCES, syncMineralEstate } = require('./mineral-estate');
const { syncCellMinerals } = require('./cell-minerals');
const { syncLandRules, waiting } = require('./land-rules');
const { syncGeochem, syncTownshipGeochem } = require('./geochem');
const { syncSampleDots } = require('./sample-dots');
const { createScienceBase } = require('../sciencebase');
const { syncPrices } = require('./prices');
const { syncDeposits } = require('./deposits');
const { syncEmri, syncNewMexico, syncOregon } = require('./assays');
const { syncReports } = require('./reports');
const { syncActiveMines, syncCores, syncDistricts } = require('./arizona');
const { syncPotential } = require('./potential');
const { syncRocks, syncYoungFaults } = require('./rocks');
const { SOURCES: WASTE_SOURCES, syncWaste, syncWasteRecords } = require('./waste');
const { syncPlaceNames } = require('./place-names');
const { syncMarketPrices } = require('./market-prices');
const { syncMonthlyPrices } = require('./monthly-prices');
const { createWorldBank } = require('../worldbank');
const { readToken } = require('../bcentral');

// `once` marks data that does not change from week to week: it is loaded when
// missing and never counts as overdue. `after` names the steps a derived step
// is worked out from: it is due whenever one of them is, whatever its own age.
// `days` is for a source that is read more often than the rest, and `ready` says
// whether one that needs an account has what it needs; until then it is left out.
const stepName = (source) => source.replaceAll('_', '-');
const HOLDERS = ['claims', ...LISTINGS.map((source) => stepName(source.replace('claims_', 'names-'))), ...Object.keys(BLM_LAYERS).map(stepName)];
const MINES = MINE_SOURCES.map(stepName); // mines-usmin, mines-id ... mines-or
const ESTATE = Object.keys(ESTATE_SOURCES).map(stepName); // minerals-co ... minerals-or-wa
const WASTE = WASTE_SOURCES.map(stepName); // waste-shapes, waste-points, waste-inventory
const CLOSURES = ['withdrawals', 'usfs-withdrawals', 'wilderness', 'study-areas', 'monuments', 'acec', 'usfs-wilderness', 'forest-areas', 'sattitla', 'forest-rivers', 'rivers', 'las-vegas', 'acquired-land', 'surface'];
const STEPS = {
  states: { source: 'blm_states', once: true, run: syncStates },
  // To name the county in the files of a candidate.
  counties: { source: 'census_counties', once: true, run: syncCounties() },
  claims: { source: 'blm_claims_open', run: syncOpenClaims },
  // One step per listing service, so one failing does not stop the others:
  // names-nv, names-az ... names-wy.
  ...Object.fromEntries(LISTINGS.map((source) => [
    source.replace('claims_', 'names-').replaceAll('_', '-'), { source, run: syncClaimants(source) },
  ])),
  // BLM's own claimants, for the active claims that no listing names: after the claims and the listings of that state.
  'blm-names-ak': { source: 'blm_names_ak', after: ['claims'], run: syncClaimants('blm_names_ak') },
  'blm-names-nm': { source: 'blm_names_nm', after: ['claims', 'names-nm'], run: syncClaimants('blm_names_nm') },
  // Reads only what the claims and names steps stored, so it follows them all.
  'inferred-owners': { source: 'claims_inferred', after: HOLDERS, run: syncInferredOwners },
  // Who holds each claim and at what tier: after every listed and inferred holder is known.
  'claim-owners': { source: 'claim_owners', after: [...HOLDERS, 'inferred-owners'], run: syncClaimOwners },
  withdrawals: { source: 'blm_withdrawals', run: syncWithdrawals },
  // From the Forest Service's open data site: its own server does not answer.
  'usfs-withdrawals': { source: 'usfs_withdrawals', run: (db, arcgis, options) => syncUsfsWithdrawals(db, createHubClient(), options) },
  wilderness: { source: 'blm_wilderness_wsa', run: syncDesignation('blm_wilderness_wsa') },
  'study-areas': { source: 'blm_wsa', run: syncDesignation('blm_wsa') },
  monuments: { source: 'blm_monuments_nca', run: syncDesignation('blm_monuments_nca') },
  acec: { source: 'blm_acec', run: syncDesignation('blm_acec') },
  'usfs-wilderness': { source: 'usfs_wilderness', run: syncDesignation('usfs_wilderness') },
  // Monuments, recreation areas and the like on forest land that a law closes; one is too new for that source.
  'forest-areas': { source: 'usfs_designated', run: syncAreasByLaw },
  sattitla: { source: 'sattitla', once: true, run: syncDesignation('sattitla') },
  // Strips along wild rivers. The Forest Service first: where it draws a corridor, its class decides.
  'forest-rivers': { source: 'usfs_rivers', run: syncRivers('usfs_rivers') },
  rivers: { source: 'blm_rivers', run: syncRivers('blm_rivers') },
  'las-vegas': { source: 'las_vegas_disposal', run: syncDesignation('las_vegas_disposal') },
  // A warning only, unless a setting on the Rules page closes it.
  'acquired-land': { source: 'usfs_acquired', run: syncDesignation('usfs_acquired') },
  surface: { source: 'blm_sma', run: syncSurface },
  grid: { source: 'blm_plss', once: true, run: syncGrid },
  // For the search box only.
  'place-names': { source: 'usgs_names', once: true, run: syncPlaceNames() },
  // The USGS stopped updating it in 2011. After the grid, to say how many records lie outside it.
  mrds: { source: 'usgs_mrds', once: true, run: syncMrds },
  // The minerals that can be followed, from newer sources; after MRDS, whose record of a mine is the one that counts.
  ...Object.fromEntries(MINE_SOURCES.map((source) => [stepName(source), { source, once: MINES_ONCE.includes(source), run: syncMines(source) }])),
  // Which of all those records are of one mine.
  'mine-repeats': { source: 'mine_repeats', after: ['mrds', ...MINES], run: syncMineRepeats },
  // Who owns the minerals, a step per BLM state office. A layer not edited since is not read again.
  ...Object.fromEntries(Object.keys(ESTATE_SOURCES).map((source) => [stepName(source), { source, run: syncMineralEstate(source) }])),
  // The USGS samples are read again only when the USGS changed them.
  geochem: { source: 'usgs_geochem', run: syncGeochem },
  'township-geochem': { source: 'township_geochem', after: ['geochem', 'grid'], run: syncTownshipGeochem },
  // The same samples as dots of the Geology view. Shown only.
  'sample-dots': { source: 'sample_dots', after: ['geochem'], run: syncSampleDots },
  // The USGS publishes prices once a year: each sync asks whether there is a new file. No ranking reads them.
  prices: { source: 'usgs_prices', run: (db) => syncPrices(createScienceBase())(db) },
  // Metal prices of the day. The bank publishes in the morning of Chile, so half a day apart catches each one.
  'market-prices': { source: 'bcch_prices', days: 0.5, ready: () => readToken() !== null, run: syncMarketPrices() },
  // Monthly averages, which need no account. A new month comes in the first days of the next; asked for once a day.
  'monthly-prices': { source: 'wb_prices', days: 0.8, run: syncMonthlyPrices(createWorldBank({ timeoutMs: 20000, retries: 1 })) },
  // Known deposits: evidence of ranked ground, and drawn on the map.
  deposits: { source: 'usgs_deposits', run: (db) => syncDeposits(createScienceBase())(db) },
  // Analyses are evidence of ranked ground; the reports and Utah's minerals are shown only. Earth MRI and Utah are read again only when
  // they changed; the tables of New Mexico and Oregon are finished. After the grid, which places Oregon's, and after the
  // samples, to tell which are there already.
  'assays-emri': { source: 'assays_emri', run: (db) => syncEmri(createScienceBase({ timeoutMs: 300000 }))(db) },
  'assays-nm': { source: 'assays_nm', once: true, run: syncNewMexico() },
  'assays-or': { source: 'assays_or', once: true, run: syncOregon },
  'reports-nv': { source: 'reports_nv', run: syncReports },
  'potential-ut': { source: 'potential_ut', run: syncPotential },
  // Dated editions of the Arizona survey, shown only; the districts above all may never count as evidence.
  'mines-active-az': { source: 'mines_active_az', once: true, run: syncActiveMines() },
  'cores-az': { source: 'cores_az', once: true, run: syncCores() },
  'districts-az': { source: 'districts_az', once: true, run: syncDistricts() },
  // Mine waste and tailings, for a view of their own: read again only when the USGS changed them, and never ranked. How much of it is
  // likely open follows the ranked ground by itself (placeWaste in src/sync/waste.js).
  ...Object.fromEntries(WASTE_SOURCES.map((source) => [stepName(source), { source, run: syncWaste(source) }])),
  'waste-records': { source: 'waste_records', after: [...WASTE, 'mrds', ...MINES, 'mine-repeats'], run: syncWasteRecords },
  // Rock units and faults of the USGS, for the Geology view: read again only when they changed, and never ranked.
  rocks: { source: 'usgs_rocks', after: ['states'], run: syncRocks },
  'young-faults': { source: 'usgs_young_faults', after: ['states'], run: syncYoungFaults },
  // Reads only what the claims, names and grid steps stored, so it follows them.
  'claims-on-grid': { source: 'claims_on_grid', after: [...HOLDERS, 'grid'], run: syncClaimsOnGrid },
  // After the active claims and the grid: it measures each closed claim against both.
  'closed-claims': { source: 'blm_claims_closed', after: ['claims', 'grid'], run: syncClosedClaims },
  // Who held the ground of closed claims: BLM's records of March 2025, read once, and the ground worked out from them and the closings since.
  'past-claims': { source: 'claims_historic', once: true, run: syncPastClaims },
  'past-ground': { source: 'past_ground', after: ['past-claims', 'closed-claims', ...HOLDERS, 'grid'], run: syncPastGround },
  // Notices and Plans of Operations; after the grid, which gives each its township.
  notices: { source: 'blm_notices', after: ['grid'], run: syncOperations('blm_notices') },
  plans: { source: 'blm_plans', after: ['grid'], run: syncOperations('blm_plans') },
  // Private land over federal minerals, in every township and section.
  'cell-minerals': { source: 'cell_minerals', after: [...ESTATE, 'claims', 'claims-on-grid', ...CLOSURES, 'grid'], run: syncCellMinerals },
  // The settings of the Rules page: laid over the land by every step that stores land, and by this one when one was changed.
  // `isWaiting`: due at once when a change was saved and not worked out, because the PC went off, say.
  rules: { source: 'land_rules', after: CLOSURES, run: syncLandRules, isWaiting: async (db) => (await waiting(db)).waits },
  // The claims entered lately, joined by holder, for the Explorer; before the ranking, which asks which of them are of a staking worth the name.
  staking: { source: 'staking_groups', after: [...HOLDERS, 'inferred-owners', 'claim-owners', 'claims-on-grid'], run: syncStakingGroups },
  // Ranked ground: evidence, open ground around the claims, closeness to recent ones, and the blocks of both rankings.
  targets: {
    source: 'cell_targets', run: syncTargets,
    after: ['mrds', ...MINES, 'mine-repeats', 'deposits', 'geochem', 'assays-emri', 'assays-nm', 'assays-or', 'claims', 'claim-owners', 'claims-on-grid', 'staking', ...CLOSURES, 'grid', 'rules'],
  },
  // Saved candidates against the new claims and closures; the holders, to name who claimed.
  candidates: {
    source: 'candidate_check', run: syncCandidates,
    after: ['claims', 'claims-on-grid', 'claim-owners', ...CLOSURES, ...ESTATE, 'rules'],
  },
  // The rows of the Activity page. Reads only what the steps above stored.
  alerts: { source: 'alerts', after: [...HOLDERS, 'claim-owners', 'claims-on-grid', 'closed-claims', 'notices', 'plans', 'targets'], run: syncActivity },
  // The app checks its own copy: against BLM's counts, and the ranking of stakers against a second tally.
  checks: { source: 'copy_checks', after: ['claims', 'claim-owners'], run: syncChecks },
};

const isReady = (step) => !step.ready || step.ready();

// The steps a plain sync runs. Data loaded once is skipped, unless it is
// missing or the last attempt to load it failed.
async function stepsToRun(db) {
  const { rows } = await db.query(
    'SELECT DISTINCT ON (source_code) source_code, status FROM meta.sync_run ORDER BY source_code, id DESC'
  );
  const latest = new Map(rows.map((r) => [r.source_code, r.status]));
  return Object.keys(STEPS).filter(
    (name) => isReady(STEPS[name]) && (!STEPS[name].once || !['ok', 'warning'].includes(latest.get(STEPS[name].source)))
  );
}

module.exports = { STEPS, CLOSURES, stepsToRun, isReady };
