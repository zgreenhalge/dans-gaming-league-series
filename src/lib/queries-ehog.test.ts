/**
 * Regression harness for queries.ts's EHOG functions — getPlayerEhogRating,
 * getAllEhogSnapshots, getSeasonEhogRatings, getBatchMatchRatingDeltas, getMatchRatingDeltas,
 * getPlayerRatings. getPlayerRatings covers all three player-rating fallback tiers: full history
 * (player 1), seed_ehog-only (player 6), and neither (player 7).
 *
 * Run:  npx vitest run src/lib/queries-ehog.test.ts
 */

import assert from 'node:assert/strict';
import { __setTestAdminClient } from './supabase-admin';
import { createFakeSupabaseClient } from './test-support/fakeSupabase';
import { buildFakeDb } from './test-support/fixtures';
import { matchesSnapshot } from './test-support/snapshot';
import { test, report } from './test-support/miniTest';

__setTestAdminClient(createFakeSupabaseClient(buildFakeDb()));

import {
  getPlayerEhogRating,
  getAllEhogSnapshots,
  getSeasonEhogRatings,
  getBatchMatchRatingDeltas,
  getMatchRatingDeltas,
  getPlayerRatings,
  getCurrentEhogRating,
} from './queries';

async function main() {
  await test('getPlayerEhogRating(1) — full history across 2 matches, snapshot', async () => {
    const data = await getPlayerEhogRating(1);
    assert.equal(data.history.length, 2);
    matchesSnapshot('getPlayerEhogRating-1', data);
  });

  await test('getPlayerEhogRating(6) — Frank, no rating rows at all, current+history both empty', async () => {
    const data = await getPlayerEhogRating(6);
    assert.equal(data.currentRating, null);
    assert.deepEqual(data.history, []);
  });

  await test('getCurrentEhogRating: matches getPlayerEhogRating\'s current rating, null without one', async () => {
    assert.equal(await getCurrentEhogRating(1), (await getPlayerEhogRating(1)).currentRating);
    assert.equal(await getCurrentEhogRating(6), null);
  });

  await test('getAllEhogSnapshots() — latest per player per season segment, snapshot', async () => {
    matchesSnapshot('getAllEhogSnapshots', await getAllEhogSnapshots());
  });

  await test('getSeasonEhogRatings(1) — latest rating per player for season 1, snapshot', async () => {
    matchesSnapshot('getSeasonEhogRatings-1', await getSeasonEhogRatings(1, 'regular'));
  });

  await test('getSeasonEhogRatings(3) — season with no matches returns {}', async () => {
    assert.deepEqual(await getSeasonEhogRatings(3, 'regular'), {});
  });

  await test('getBatchMatchRatingDeltas([100, 200]) — snapshot', async () => {
    const deltas = await getBatchMatchRatingDeltas([100, 200]);
    matchesSnapshot('getBatchMatchRatingDeltas', deltas);
  });

  await test('getMatchRatingDeltas(100) — snapshot', async () => {
    matchesSnapshot('getMatchRatingDeltas-100', await getMatchRatingDeltas(100));
  });

  await test('getPlayerRatings([1, 6, 7]) — full history, seed-only fallback, global default, snapshot', async () => {
    const ratings = await getPlayerRatings([1, 6, 7]);
    const byId = new Map(ratings.map((r) => [r.playerId, r]));
    assert.equal(byId.get(1)!.ehogRating, 1450); // from history
    assert.equal(byId.get(6)!.ehogRating, 1250); // seed_ehog fallback
    assert.notEqual(byId.get(7)!.ehogRating, 1250); // neither — global default
    matchesSnapshot('getPlayerRatings-1-6-7', ratings);
  });

  report();
}

await main();
