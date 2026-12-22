/**
 * What a player's gauntlet history carries into regular-season schedule generation: side balance and
 * nothing else. `getLedgerSeed()` (the history the round robin starts from, and the same
 * `getSideBalance()` the format planner's seed reads) counts gauntlet matches toward each player's
 * Shirts/Skins balance but not toward the short-count rotation, and passes no earlier matches, so
 * nothing about who plays whom or how often reads the gauntlet. Fed to either engine, a balance
 * skewed only by gauntlet play moves the Shirts/Skins labels and leaves the matchups alone. See
 * docs/calculations.md's "Gauntlet history in schedule generation".
 *
 * Uses its own small db: an archived regular season where everyone plays twice with even sides, and
 * its gauntlet, where players 1-2 are always Shirts and 3-5 always Skins over uneven match counts.
 *
 * Run:  npx vitest run src/lib/queries-ledger-seed.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { test, report } from './test-support/miniTest';
import { buildRosterSchedule } from './season-schedule-engine';
import { buildFormatPlan } from './season-format';
import { buildLedger, type MatchPlan } from './matchup-ledger';
import { balanceCost } from './season-schedule';
import { BASE_FORMAT_SETTINGS, ratedPlayers } from './test-support/formatPlanFixtures';

const PLAYER_IDS = [1, 2, 3, 4, 5, 6, 7, 8];

/** Four stat rows for one match: `shirts` on SHIRTS, `skins` on SKINS. */
function sides(firstId: number, match_id: number, shirts: [number, number], skins: [number, number]) {
  return [
    ...shirts.map((player_id, i) => ({ id: firstId + i, match_id, player_id, faction: 'SHIRTS' })),
    ...skins.map((player_id, i) => ({ id: firstId + 2 + i, match_id, player_id, faction: 'SKINS' })),
  ];
}

__setTestAdminClient(
  createFakeSupabaseClient({
    ...seasonTables({ id: 1, name: 'Season 1', regular: { status: 'ARCHIVED' }, playoffs: { status: 'ARCHIVED' } }),
    weeks: [
      { id: 10, season_id: 1, phase: 'regular', week_number: 1 },
      { id: 11, season_id: 1, phase: 'regular', week_number: 2 },
      { id: 20, season_id: 1, phase: 'playoffs', week_number: 1 },
    ],
    matches: [
      { id: 1, week_id: 10, match_number: 1, final_score: '13-9', is_playoff_game: false },
      { id: 2, week_id: 10, match_number: 2, final_score: '13-9', is_playoff_game: false },
      { id: 3, week_id: 11, match_number: 1, final_score: '13-9', is_playoff_game: false },
      { id: 4, week_id: 11, match_number: 2, final_score: '13-9', is_playoff_game: false },
      { id: 5, week_id: 20, match_number: 1, final_score: '13-9', is_playoff_game: true },
      { id: 6, week_id: 20, match_number: 2, final_score: '13-9', is_playoff_game: true },
      { id: 7, week_id: 20, match_number: 3, final_score: '13-9', is_playoff_game: true },
    ],
    player_match_stats: [
      // Regular season: everyone plays twice, once on each side.
      ...sides(100, 1, [1, 2], [3, 4]),
      ...sides(110, 2, [5, 6], [7, 8]),
      ...sides(120, 3, [3, 4], [1, 2]),
      ...sides(130, 4, [7, 8], [5, 6]),
      // Gauntlet: 1-2 always Shirts, 3-5 always Skins; 1-3 play three times, 4 twice, 5 once.
      ...sides(200, 5, [1, 2], [3, 4]),
      ...sides(210, 6, [1, 2], [3, 4]),
      ...sides(220, 7, [1, 2], [3, 5]),
    ],
    players: [],
  }),
);

import { getLedgerSeed } from './queries';
import { seasonTables } from './test-support/seasonRows';

/** The worst career Shirts/Skins imbalance once `games` are added to `career`. */
function worstCareerImbalance(games: MatchPlan[], career: Map<number, number>): number {
  const total = new Map(career);
  for (const [id, delta] of buildLedger(games).sideBalance) total.set(id, (total.get(id) ?? 0) + delta);
  return balanceCost(total).worst;
}

/** Each game's four players, sides ignored — what stays put when only the labels move. */
function matchups(games: MatchPlan[]): string[] {
  return games.map((g) => [[...g.shirts].sort().join(','), [...g.skins].sort().join(',')].sort().join('|'));
}

async function main() {
  const seed = await getLedgerSeed(PLAYER_IDS);

  await test('getLedgerSeed() — gauntlet matches count toward side balance', async () => {
    assert.deepEqual(Object.fromEntries(seed.sideBalance!), { 1: 3, 2: 3, 3: -3, 4: -2, 5: -1, 6: 0, 7: 0, 8: 0 });
  });

  await test('getLedgerSeed() — gauntlet match counts stay out of the short-count rotation', async () => {
    // The gauntlet's uneven counts would put players 4 and 5 on the short count if it were read.
    assert.deepEqual(Object.fromEntries(seed.shortCounts!), Object.fromEntries(PLAYER_IDS.map((id) => [id, 0])));
  });

  await test('getLedgerSeed() — passes no earlier matches, so no pairing or game-count history', async () => {
    assert.equal(seed.matches, undefined);
  });

  await test('round robin: a gauntlet-only side imbalance moves the labels, not the matchups', async () => {
    const career = seed.sideBalance!;
    const games = (plan: ReturnType<typeof buildRosterSchedule>) => plan.flatMap((w) => w.matches);
    const seeded = games(buildRosterSchedule(PLAYER_IDS, { seed }));
    const unseeded = games(buildRosterSchedule(PLAYER_IDS, { seed: { shortCounts: seed.shortCounts } }));
    assert.deepEqual(matchups(seeded), matchups(unseeded));
    assert.ok(
      worstCareerImbalance(seeded, career) < worstCareerImbalance(unseeded, career),
      `seeded ${worstCareerImbalance(seeded, career)} should be below unseeded ${worstCareerImbalance(unseeded, career)}`,
    );
  });

  await test('format planner: a gauntlet-only side imbalance moves the labels, not the matchups', async () => {
    const career = seed.sideBalance!;
    const plan = (withSeed: boolean) => {
      const result = buildFormatPlan(ratedPlayers(8), { ...BASE_FORMAT_SETTINGS, weeks: 6 }, { effort: 0.5, seed: withSeed ? { sideBalance: career } : undefined });
      assert.ok(result.ok);
      return result.plan.weeks.flatMap((w) => w.divisions.flatMap((d) => d.games));
    };
    const seeded = plan(true);
    const unseeded = plan(false);
    assert.deepEqual(matchups(seeded), matchups(unseeded));
    assert.ok(
      worstCareerImbalance(seeded, career) < worstCareerImbalance(unseeded, career),
      `seeded ${worstCareerImbalance(seeded, career)} should be below unseeded ${worstCareerImbalance(unseeded, career)}`,
    );
  });

  report();
}

await main();
