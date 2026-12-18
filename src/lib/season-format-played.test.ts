/**
 * Planning the rest of a season from weeks already played: the played weeks stay as the plan's first
 * half, the new weeks continue the numbering, a reshuffle drafts the second half from the played
 * weeks' real records, and the new weeks avoid repeating the played weeks' teammate pairs.
 *
 * Run:  npx vitest run src/lib/season-format-played.test.ts
 */

import assert from 'node:assert/strict';
import { buildFormatPlan, type FormatRecord, type PlayedHalf } from './season-format';
import { buildLedger } from './matchup-ledger';
import { BASE_FORMAT_SETTINGS, formatPlanFor, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';

const PLAYERS = ratedPlayers(12);
const SETTINGS = { ...BASE_FORMAT_SETTINGS, weeks: 6, divisions: 2, halfwayShuffle: true };

/** The first `count` weeks of a planned season, "played" with the given win/loss records. */
function playedFrom(plan: ReturnType<typeof formatPlanFor>, count: number, records: Map<number, FormatRecord>): PlayedHalf {
  return { weeks: plan.weeks.slice(0, count), divisions: plan.halves[0].divisions, records };
}

async function main() {
  const base = formatPlanFor(12, SETTINGS);
  // Players 1-6 won every game, 7-12 lost every game, whatever the plan said.
  const records = new Map(PLAYERS.map((p) => [p.playerId, p.playerId <= 6 ? { wins: 3, losses: 0 } : { wins: 0, losses: 3 }]));

  await test('played weeks: stay the first half and the plan continues their numbering', async () => {
    const played = playedFrom(base, 3, records);
    const result = buildFormatPlan(PLAYERS, SETTINGS, { effort: 0.2, played });
    assert.ok(result.ok);
    const { plan } = result;
    assert.deepEqual(plan.weeks.slice(0, 3), played.weeks);
    assert.deepEqual(plan.weeks.map((w) => w.week), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(plan.weeks.slice(3).map((w) => w.half), [2, 2, 2]);
    assert.deepEqual(plan.halves[0].divisions, played.divisions);
  });

  await test('played weeks: a reshuffle drafts the second half from the real records', async () => {
    const result = buildFormatPlan(PLAYERS, { ...SETTINGS, draftOrder: 'snake' }, { effort: 0.2, played: playedFrom(base, 3, records) });
    assert.ok(result.ok);
    const half = result.plan.halves[1];
    assert.equal(half.draftedBy, 'first-half-win-rate');
    assert.deepEqual(half.records, Object.fromEntries(records));
    // Snake order over a perfect split: division 1 gets 6 players, and the snake alternates winners
    // and losers between divisions, so each division holds three of the six winners.
    for (const division of half.divisions) assert.equal(division.filter((id) => id <= 6).length, 3);
  });

  await test('played weeks: the new weeks avoid teammate pairs the played weeks already made', async () => {
    const oneDivision = { ...BASE_FORMAT_SETTINGS, weeks: 6 };
    const full = formatPlanFor(12, oneDivision);
    const playedGames = full.weeks.slice(0, 3).flatMap((w) => w.divisions.flatMap((d) => d.games));
    const playedPairs = new Set(buildLedger(playedGames).teammateCounts.keys());
    const result = buildFormatPlan(PLAYERS, oneDivision, { effort: 0.5, played: playedFrom(full, 3, new Map()) });
    assert.ok(result.ok);
    const newGames = result.plan.weeks.slice(3).flatMap((w) => w.divisions.flatMap((d) => d.games));
    const repeats = [...buildLedger(newGames).teammateCounts.keys()].filter((k) => playedPairs.has(k)).length;
    assert.ok(repeats <= 1, `${repeats} played teammate pairs repeated`);
  });

  await test('played weeks: without a reshuffle the second half keeps the played divisions', async () => {
    const settings = { ...SETTINGS, halfwayShuffle: false };
    const plan = formatPlanFor(12, settings);
    const result = buildFormatPlan(PLAYERS, settings, { effort: 0.2, played: playedFrom(plan, 3, records) });
    assert.ok(result.ok);
    assert.deepEqual(result.plan.halves[1].divisions, plan.halves[0].divisions);
  });

  await test('played weeks: none, or all of the season, is refused', async () => {
    for (const count of [0, 6]) {
      const result = buildFormatPlan(PLAYERS, SETTINGS, { effort: 0.2, played: playedFrom(base, count, records) });
      assert.equal(result.ok, false, `${count} played weeks`);
    }
  });

  report();
}

await main();
