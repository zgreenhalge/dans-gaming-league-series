/**
 * The two ways to count who has been teammates and opponents — the annealer's typed-array history
 * (`PairCounts`, `recordGame()` in `season-format.ts`) and the ledger every other engine reads
 * (`buildLedger()` in `matchup-ledger.ts`) — agree on any game list.
 *
 * Run:  npx vitest run src/lib/matchup-parity.test.ts
 */

import assert from 'node:assert/strict';
import { buildLedger } from './matchup-ledger';
import { seededRandom, shuffled } from './rng';
import { recordGame, type PairCounts } from './season-format';
import { pairKey, type MatchPlan } from './season-schedule';
import { test, report } from './test-support/miniTest';

/** `count` random games over `playerIds` (ids deliberately not equal to their index). */
function randomGames(playerIds: number[], count: number, rand: () => number): MatchPlan[] {
  return Array.from({ length: count }, () => {
    const [a, b, c, d] = shuffled(playerIds, rand);
    return { shirts: [a, b], skins: [c, d] };
  });
}

/** Feeds `games` through `recordGame()` and reads the teammate counts and opponent pair set back out. */
function typedArrayHistory(playerIds: number[], games: MatchPlan[]) {
  const n = playerIds.length;
  const index = new Map(playerIds.map((id, i) => [id, i]));
  const counts: PairCounts = { mates: new Int16Array(n * n), opps: new Int16Array(n * n) };
  for (const m of games) {
    const [a, b, c, d] = [...m.shirts, ...m.skins].map((id) => index.get(id)!);
    recordGame(counts, n, a, b, c, d);
  }
  const teammateCounts = new Map<string, number>();
  const opponentPairs = new Set<string>();
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const key = pairKey(playerIds[i], playerIds[j]);
      if (counts.mates[i * n + j] > 0) teammateCounts.set(key, counts.mates[i * n + j]);
      if (counts.opps[i * n + j] > 0) opponentPairs.add(key);
    }
  }
  return { teammateCounts, opponentPairs };
}

async function main() {
  const playerIds = [11, 4, 27, 9, 30, 2, 18, 5];

  await test('PairCounts and buildLedger() agree on teammate counts and opponent pairs', async () => {
    for (const seed of [1, 2, 3]) {
      const games = randomGames(playerIds, 20, seededRandom(seed));
      const fromArrays = typedArrayHistory(playerIds, games);
      const ledger = buildLedger(games);
      assert.deepEqual([...fromArrays.teammateCounts].sort(), [...ledger.teammateCounts].sort());
      assert.deepEqual([...fromArrays.opponentPairs].sort(), [...ledger.opponentPairs].sort());
    }
  });

  await test('PairCounts and buildLedger() agree on an empty game list', async () => {
    const fromArrays = typedArrayHistory(playerIds, []);
    const ledger = buildLedger([]);
    assert.equal(fromArrays.teammateCounts.size, ledger.teammateCounts.size);
    assert.equal(fromArrays.opponentPairs.size, ledger.opponentPairs.size);
  });

  report();
}

await main();
