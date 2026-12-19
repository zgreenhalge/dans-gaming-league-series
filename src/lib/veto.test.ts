/**
 * Unit tests for the pick/ban formats. isVetoComplete gates server provisioning (the
 * incomplete->complete transition fires it), so both formats — four-ban (4 bans, no pick/side) and
 * pick-ban (bans + pick + starting side) — need their own case, plus that a partial set of fields in
 * either isn't mistaken for complete. seasonVetoFormat decides a season's format.
 *
 * Run:  npx vitest run src/lib/veto.test.ts
 */

import assert from 'node:assert/strict';
import { fourBanPick, isVetoComplete, seasonVetoFormat, isVetoWindowOpen, vetoWindowOpensAt, VETO_WINDOW_LEAD_MS, type VetoFields } from './veto';
import { test, report } from './test-support/miniTest';

const full: VetoFields = {
  shirts_ban: 'Palais',
  shirts_ban2: 'Nuke',
  skins_ban1: 'Vertigo',
  skins_ban2: 'Ascent',
  shirts_pick: 'Train Yard',
  skins_starting_side: 'CT',
};

test('isVetoComplete: four-ban only needs the 4 bans', () => {
  const m: VetoFields = { ...full, shirts_pick: null, skins_starting_side: null };
  assert.equal(isVetoComplete(m, 'four-ban'), true);
});

test('isVetoComplete: four-ban with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null, skins_starting_side: null, skins_ban2: null };
  assert.equal(isVetoComplete(m, 'four-ban'), false);
});

test('isVetoComplete: pick-ban needs bans + pick + starting side', () => {
  assert.equal(isVetoComplete(full, 'pick-ban'), true);
});

test('isVetoComplete: pick-ban with all 4 bans but no pick is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null };
  assert.equal(isVetoComplete(m, 'pick-ban'), false);
});

test('isVetoComplete: pick-ban is complete even without shirts_ban2 (not one of its steps)', () => {
  const m: VetoFields = { ...full, shirts_ban2: null };
  assert.equal(isVetoComplete(m, 'pick-ban'), true);
});

test('isVetoComplete: pick-ban with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, skins_ban1: null };
  assert.equal(isVetoComplete(m, 'pick-ban'), false);
});

test('isVetoComplete: pick-ban with a pick but no starting side is incomplete', () => {
  const m: VetoFields = { ...full, skins_starting_side: null };
  assert.equal(isVetoComplete(m, 'pick-ban'), false);
});

test('isVetoComplete: all-null is incomplete in both formats', () => {
  const m: VetoFields = {
    shirts_ban: null,
    shirts_ban2: null,
    skins_ban1: null,
    skins_ban2: null,
    shirts_pick: null,
    skins_starting_side: null,
  };
  assert.equal(isVetoComplete(m, 'four-ban'), false);
  assert.equal(isVetoComplete(m, 'pick-ban'), false);
});

test('isVetoWindowOpen: opens exactly at vetoWindowOpensAt(), VETO_WINDOW_LEAD_MS before the scheduled time', () => {
  const scheduledAt = '2026-11-06T01:00:00.000Z';
  const opensAt = vetoWindowOpensAt(scheduledAt);
  assert.equal(opensAt, Date.parse(scheduledAt) - VETO_WINDOW_LEAD_MS);
  assert.equal(isVetoWindowOpen(scheduledAt, opensAt - 1), false);
  assert.equal(isVetoWindowOpen(scheduledAt, opensAt), true);
  assert.equal(isVetoWindowOpen(null, opensAt), false);
});

const POOL = ['Palais', 'Nuke', 'Vertigo', 'Ascent', 'Train Yard'];

test('fourBanPick: the one map left after 4 bans', () => {
  assert.equal(fourBanPick({ ...full, shirts_pick: null }, POOL), 'Train Yard');
});

test('fourBanPick: null while a ban is missing', () => {
  assert.equal(fourBanPick({ ...full, shirts_pick: null, skins_ban2: null }, POOL), null);
});

test('fourBanPick: null when the bans leave more than one map', () => {
  assert.equal(fourBanPick({ ...full, shirts_pick: null }, [...POOL, 'Inferno']), null);
});

test('seasonVetoFormat: a regular season is pick-ban, a gauntlet its playoffs settings\' format, four-ban without stored settings', () => {
  const phase = (veto: string) => ({ kind: 'playoffs', fieldSize: 8, settings: { qualifiers: 8, rounds: [{ pods: ['wildcard', 'single'], seating: 'tiered' }], podPairing: 'seed-advantage', veto } });
  assert.equal(seasonVetoFormat({ is_gauntlet: false, format_settings: null }), 'pick-ban');
  assert.equal(seasonVetoFormat({ is_gauntlet: true, format_settings: null }), 'four-ban');
  assert.equal(seasonVetoFormat({ is_gauntlet: true, format_settings: phase('pick-ban') }), 'pick-ban');
  assert.equal(seasonVetoFormat({ is_gauntlet: true, format_settings: phase('four-ban') }), 'four-ban');
  assert.equal(seasonVetoFormat({ is_gauntlet: true, format_settings: phase('something-else') }), 'four-ban', 'unreadable settings read as none');
});

report();
