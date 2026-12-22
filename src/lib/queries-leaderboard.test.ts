/**
 * Regression harness for queries.ts's leaderboard functions — getSeasonLeaderboard,
 * getCareerLeaderboard, getAllLeaderboards.
 *
 * Run:  npx vitest run src/lib/queries-leaderboard.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { buildFakeDb } from './test-support/fixtures';
import { phaseRow } from './test-support/seasonRows';
import { matchesSnapshot } from './test-support/snapshot';
import { canonicalSort, deriveRates } from './util';
import type { LeaderboardRowWithId } from './types';

__setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));

import { getSeasonLeaderboard, getSeasonStandingNames, getCareerLeaderboard, getAllLeaderboards, getSideBalance } from './queries';
import { test, report } from './test-support/miniTest';

function assertCanonicallySorted(
  rows: { player_name: string; matches_won: number; rwr_percentage: number; overall_adr: number }[],
  label: string,
) {
  for (let i = 1; i < rows.length; i++) {
    assert.ok(
      canonicalSort(rows[i - 1], rows[i]) <= 0,
      `${label}: row ${i - 1} (${rows[i - 1].player_name}) should sort before/equal row ${i} (${rows[i].player_name})`,
    );
  }
}

/** Guards against a duplicate inline reimplementation of `deriveRates()` silently reappearing. */
function assertRatesMatchDeriveRates(rows: LeaderboardRowWithId[], label: string) {
  for (const r of rows) {
    const rates = deriveRates(r);
    assert.equal(r.win_rate_percentage, rates.win_rate_percentage, `${label}: ${r.player_name} win_rate_percentage`);
    assert.equal(r.kd_ratio, rates.kd_ratio, `${label}: ${r.player_name} kd_ratio`);
    assert.equal(r.rwr_percentage, rates.rwr_percentage, `${label}: ${r.player_name} rwr_percentage`);
    assert.equal(r.overall_adr, rates.overall_adr, `${label}: ${r.player_name} overall_adr`);
  }
}

async function main() {
  await test('getSeasonLeaderboard(1) — 4 played rows + 4 zero-stat rostered-but-unplayed rows, canonically sorted, snapshot', async () => {
    const rows = await getSeasonLeaderboard(1);
    // Players 1-4 have real stats from match 100; players 5-8 are rostered (via matches 101/102's
    // pre-staged player_match_stats rows) but have no player_season_leaderboard entry yet.
    assert.equal(rows.length, 8);
    assert.equal(rows.filter((r) => r.matches_played > 0).length, 4);
    assertCanonicallySorted(rows, 'getSeasonLeaderboard(1)');
    matchesSnapshot('getSeasonLeaderboard-1', rows);
  });

  await test('getSeasonStandingNames(1) — the played rows of getSeasonLeaderboard(1), same order', async () => {
    const played = (await getSeasonLeaderboard(1)).filter((r) => r.matches_played > 0).map((r) => r.player_name);
    assert.deepEqual(await getSeasonStandingNames(1), played);
    assert.deepEqual(await getSeasonStandingNames(9999), []);
  });

  await test('getSeasonLeaderboard(3) — active season, only zero-stat rostered players, snapshot', async () => {
    const rows = await getSeasonLeaderboard(3);
    // Match 400's rostered players (1, 5, 6, 7) haven't played yet.
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.matches_played === 0));
    matchesSnapshot('getSeasonLeaderboard-3', rows);
  });

  await test('getSeasonLeaderboard(4) — a season with only gauntlet matches has no player_season_leaderboard rows', async () => {
    assert.deepEqual(await getSeasonLeaderboard(4), []);
  });

  await test('getCareerLeaderboard() — sums across seasons, canonically sorted, snapshot', async () => {
    const rows = await getCareerLeaderboard();
    assertCanonicallySorted(rows, 'getCareerLeaderboard()');
    assertRatesMatchDeriveRates(rows, 'getCareerLeaderboard()');
    matchesSnapshot('getCareerLeaderboard', rows);
  });

  await test('getAllLeaderboards() — one entry per season with leaderboard rows, snapshot', async () => {
    const map = await getAllLeaderboards();
    matchesSnapshot('getAllLeaderboards', map);
  });

  await test('getSideBalance() — real career (SHIRTS - SKINS), unified across regular season and gauntlet, played matches only', async () => {
    // Alice(1)/Bob(2): SHIRTS in played match 100 (regular) and 200 (gauntlet) -> +2 each.
    // Carol(3)/Dave(4): SKINS in match 100, SHIRTS in played orphan-gauntlet match 300 -> net 0.
    // Erin(5)/Frank(6): SKINS in match 200 only -> -1 each. Grace(7)/Heidi(8): SKINS in match 300 -> -1 each.
    // Matches 101 and 102 (both unplayed) are excluded by isPlayedScore() despite having rows.
    const balance = await getSideBalance([1, 2, 3, 4, 5, 6, 7, 8, 999]);
    assert.deepEqual(
      Object.fromEntries(balance),
      { 1: 2, 2: 2, 3: 0, 4: 0, 5: -1, 6: -1, 7: -1, 8: -1, 999: 0 },
    );
  });

  await test('getSideBalance({ includeUnplayedInSeasonId }) — also counts that season\'s already-decided-but-unplayed playoffs rows', async () => {
    // Match 400 (unplayed, Season 6 / id 3) has faction-assigned player_match_stats rows. As a
    // playoffs match, opting its season in counts them on top of career-played history; a different
    // season's unplayed rows (match 101, Season 5 / id 1) stay excluded.
    const db = buildFakeDb();
    db.season_phases = [...db.season_phases, phaseRow(3, 'playoffs', { status: 'ACTIVE' })];
    db.weeks = db.weeks.map((w) => (w.id === 13 ? { ...w, phase: 'playoffs' } : w));
    __setTestAdminClient(createFakeSupabaseClient(db));
    const balance = await getSideBalance([1, 5, 6, 7], { includeUnplayedInSeasonId: 3 });
    assert.deepEqual(Object.fromEntries(balance), { 1: 3, 5: 0, 6: -2, 7: -2 });
    __setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));
  });

  await test('getSideBalance({ includeUnplayedInSeasonId }) — a season\'s unplayed regular-phase rows are not counted', async () => {
    assert.deepEqual(
      await getSideBalance([1, 5, 6, 7], { includeUnplayedInSeasonId: 3 }),
      await getSideBalance([1, 5, 6, 7]),
    );
  });

  await test('getSideBalance([]) — empty input short-circuits to an empty map', async () => {
    assert.deepEqual(await getSideBalance([]), new Map());
  });

  report();
}

await main();
