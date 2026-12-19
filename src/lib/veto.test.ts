/**
 * Unit tests for the veto formats: isVetoComplete — gates server provisioning (the
 * incomplete->complete transition fires it), so both the gauntlet format (4 bans, no pick/side) and
 * the regular format (bans + pick + starting side) need their own case, plus that a partial set of
 * fields in either isn't mistaken for complete — vetoAutoPick, and vetoFormat's name lookup.
 *
 * Run:  npx vitest run src/lib/veto.test.ts
 */

import assert from 'node:assert/strict';
import { VETO_FORMATS, isReadyToPlay, isVetoComplete, vetoAutoPick, vetoFormat, isVetoWindowOpen, vetoWindowOpensAt, VETO_WINDOW_LEAD_MS, type VetoFields } from './veto';
import { test, report } from './test-support/miniTest';

const gauntlet = VETO_FORMATS.gauntlet;
const regular = VETO_FORMATS.regular;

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
  assert.equal(isVetoComplete(m, gauntlet), true);
});

test('isVetoComplete: gauntlet with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null, skins_starting_side: null, skins_ban2: null };
  assert.equal(isVetoComplete(m, gauntlet), false);
});

test('isVetoComplete: regular season needs bans + pick + starting side', () => {
  assert.equal(isVetoComplete(full, regular), true);
});

test('isVetoComplete: regular season with all 4 bans but no pick is incomplete', () => {
  const m: VetoFields = { ...full, shirts_pick: null };
  assert.equal(isVetoComplete(m, regular), false);
});

test('isVetoComplete: regular season is complete even without shirts_ban2 (not a step of the regular format)', () => {
  const m: VetoFields = { ...full, shirts_ban2: null };
  assert.equal(isVetoComplete(m, regular), true);
});

test('isVetoComplete: regular season with a missing ban is incomplete', () => {
  const m: VetoFields = { ...full, skins_ban1: null };
  assert.equal(isVetoComplete(m, regular), false);
});

test('isVetoComplete: regular season with a pick but no starting side is incomplete', () => {
  const m: VetoFields = { ...full, skins_starting_side: null };
  assert.equal(isVetoComplete(m, regular), false);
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
  assert.equal(isVetoComplete(m, gauntlet), false);
  assert.equal(isVetoComplete(m, regular), false);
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

test('vetoAutoPick: the one map left after the gauntlet format\'s 4 bans', () => {
  assert.equal(vetoAutoPick({ ...full, shirts_pick: null }, gauntlet, POOL), 'Train Yard');
});

test('vetoAutoPick: null while a ban is missing', () => {
  assert.equal(vetoAutoPick({ ...full, shirts_pick: null, skins_ban2: null }, gauntlet, POOL), null);
});

test('vetoAutoPick: null when the bans leave more than one map', () => {
  assert.equal(vetoAutoPick({ ...full, shirts_pick: null }, gauntlet, [...POOL, 'Inferno']), null);
});

test('vetoAutoPick: null for a format that picks its map as a step', () => {
  assert.equal(vetoAutoPick({ ...full, shirts_pick: null }, regular, POOL), null);
});

test('vetoFormat: names resolve to their format; an unknown name throws', () => {
  assert.equal(vetoFormat('gauntlet'), gauntlet);
  assert.equal(vetoFormat('regular'), regular);
  assert.throws(() => vetoFormat('nope'), /Unknown veto format "nope"/);
});

test('isReadyToPlay: a league match follows its season format; a scrim match only needs its map', () => {
  const bansOnly: VetoFields = { ...full, shirts_pick: 'Train Yard', skins_starting_side: null };
  assert.equal(isReadyToPlay({ ...bansOnly, scrim_night_id: null }, 'gauntlet'), true);
  assert.equal(isReadyToPlay({ ...bansOnly, scrim_night_id: null }, 'regular'), false);
  const scrim: VetoFields = { shirts_ban: null, shirts_ban2: null, skins_ban1: null, skins_ban2: null, shirts_pick: 'Palais', skins_starting_side: null };
  assert.equal(isReadyToPlay({ ...scrim, scrim_night_id: 5 }, null), true);
});

report();
