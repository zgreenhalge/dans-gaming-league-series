/**
 * Regression harness for queries.ts's season-core functions — getSeasons, getSeason,
 * the roster and participant reads. Golden-master snapshots against the shared fixture
 * (test-support/fixtures.ts) pin what each returns.
 *
 * Run:  npx vitest run src/lib/queries-seasons.test.ts
 * Regenerate snapshots (only after reviewing a deliberate change):
 *   UPDATE_SNAPSHOTS=1 npx vitest run src/lib/queries-seasons.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { buildFakeDb } from './test-support/fixtures';
import { matchesSnapshot } from './test-support/snapshot';

__setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));

import { getSeasons, getSeason, getSeasonRoster, getSeasonParticipants, getSeasonPlayerCount, getActiveRegularSeason } from './queries';
import { test, report } from './test-support/miniTest';

async function main() {
  await test('getSeasons() snapshot', async () => {
    matchesSnapshot('getSeasons', await getSeasons());
  });

  await test('getSeason(1) — existing regular season, snapshot', async () => {
    matchesSnapshot('getSeason-1', await getSeason(1));
  });

  await test('getSeason(3) — a season with no gauntlet has no playoffs phase', async () => {
    assert.equal((await getSeason(3))?.playoffs, null);
  });

  await test('getSeason(9999) — nonexistent id returns null', async () => {
    assert.equal(await getSeason(9999), null);
  });

  await test('getSeasonRoster(3) — season with a roster, snapshot', async () => {
    matchesSnapshot('getSeasonRoster-3', await getSeasonRoster(3));
  });

  await test('getSeasonRoster(1) — orphan row (player_id missing from playersById) is skipped', async () => {
    assert.deepEqual(await getSeasonRoster(1), []);
  });

  await test('getSeasonPlayerCount(3) — counts the leaderboard rows, and the roster when there are none', async () => {
    assert.equal(await getSeasonPlayerCount(3, [{}, {}]), 2);
    assert.equal(await getSeasonPlayerCount(3, []), 3);
  });

  await test('getSeasonParticipants(3) — unions season_players with match-derived players not on it', async () => {
    const participants = await getSeasonParticipants(3);
    // Season 6 (id 3)'s season_players roster is Alice/Bob/Carol (players 1/2/3) — see SEASON_PLAYERS.
    // Match 400 (week 13, season 3) additionally pre-stages Erin/Frank/Grace (5/6/7), who never got a
    // season_players row — exactly the shape of a season scheduled/imported without ever writing one.
    assert.deepEqual(
      participants.map((p) => p.player_name),
      ['Alice', 'Bob', 'Carol', 'Erin', 'Frank', 'Grace'],
    );
  });

  await test('getSeasonParticipants(1) — orphan season_players row skipped like getSeasonRoster(), match-derived players still included', async () => {
    // Season 5 (id 1)'s only season_players row references player 999, missing from playersById —
    // getSeasonRoster(1) returns [] for it, same as the orphan-row test above. But season 1 has real
    // match history (players 1-8 across matches 100-102), so getSeasonParticipants(1) isn't empty.
    const participants = await getSeasonParticipants(1);
    assert.deepEqual(
      participants.map((p) => p.player_name),
      ['Alice', 'Bob', 'Carol', 'Dave', 'Erin', 'Frank', 'Grace', 'Heidi'],
    );
  });

  await test('getActiveRegularSeason() — the fixture\'s one ACTIVE season', async () => {
    const season = await getActiveRegularSeason();
    assert.equal(season?.id, 3);
    assert.equal(season?.regular.status, 'ACTIVE');
  });

  report();
}

await main();
