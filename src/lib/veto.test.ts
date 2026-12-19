/**
 * Unit tests for isVetoComplete — gates server provisioning (the incomplete->complete transition
 * fires it), so both the gauntlet shape (4 bans, no pick/side) and the regular shape (bans + pick +
 * starting side) need their own case, plus that a partial set of fields in either shape isn't
 * mistaken for complete.
 *
 * Run:  npx vitest run src/lib/veto.test.ts
 */

import assert from 'node:assert/strict';
import { gauntletAutoPick, isVetoComplete, isVetoWindowOpen, vetoWindowOpensAt, VETO_WINDOW_LEAD_MS, type VetoFields } from './veto';
import { test, report } from './test-support/miniTest';

const full: VetoFields = {
  shirts_ban: 'Palais',
  shirts_ban2: 'Nuke',
  skins_ban1: 'Vertigo',
  skins_ban2: 'Ascent',
  shirts_pick: 'Train Yard',
  skins_starting_side: 'CT',
};

test('isVetoComplete: gauntlet only needs the 4 bans', () => {
  const m: VetoFields = { ...full, shirts_pick: null, skins_starting_side: null };
  assert.equal(isVetoComplete(m, true), true);
});

test('isVetoComplete: gauntlet with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null, skins_starting_side: null, skins_ban2: null };
  assert.equal(isVetoComplete(m, true), false);
});

test('isVetoComplete: regular season needs bans + pick + starting side', () => {
  assert.equal(isVetoComplete(full, false), true);
});

test('isVetoComplete: regular season with all 4 bans but no pick is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null };
  assert.equal(isVetoComplete(m, false), false);
});

test('isVetoComplete: regular season is complete even without shirts_ban2 (not part of REGULAR_STEPS)', () => {
  const m: VetoFields = { ...full, shirts_ban2: null };
  assert.equal(isVetoComplete(m, false), true);
});

test('isVetoComplete: regular season with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, skins_ban1: null };
  assert.equal(isVetoComplete(m, false), false);
});

test('isVetoComplete: regular season with a pick but no starting side is incomplete', () => {
  const m: VetoFields = { ...full, skins_starting_side: null };
  assert.equal(isVetoComplete(m, false), false);
});

test('isVetoComplete: all-null is incomplete in both shapes', () => {
  const m: VetoFields = {
    shirts_ban: null,
    shirts_ban2: null,
    skins_ban1: null,
    skins_ban2: null,
    shirts_pick: null,
    skins_starting_side: null,
  };
  assert.equal(isVetoComplete(m, true), false);
  assert.equal(isVetoComplete(m, false), false);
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

test('gauntletAutoPick: the one map left after 4 bans', () => {
  assert.equal(gauntletAutoPick({ ...full, shirts_pick: null }, POOL), 'Train Yard');
});

test('gauntletAutoPick: null while a ban is missing', () => {
  assert.equal(gauntletAutoPick({ ...full, shirts_pick: null, skins_ban2: null }, POOL), null);
});

test('gauntletAutoPick: null when the bans leave more than one map', () => {
  assert.equal(gauntletAutoPick({ ...full, shirts_pick: null }, [...POOL, 'Inferno']), null);
});

report();
