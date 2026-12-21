/**
 * Unit tests for a gauntlet pod's two games (`seedAdvantageGames()`, `balancedGames()`).
 *
 * Run:  npx vitest run src/lib/pod-games.test.ts
 */

import assert from 'node:assert/strict';
import { balancedGames, seedAdvantageGames, type PodGame } from './pod-games';
import { test, report } from './test-support/miniTest';

/** Seeds 1-4, strongest first. */
const RATED = [35, 29, 23, 17].map((mu, i) => ({ playerId: i + 1, mu, sigma: 2, ehogRating: mu * 40 }));

/** A game's split as text, independent of which pair is SHIRTS: "1+3 vs 2+4". */
function split(g: PodGame): string {
  return [g.shirts, g.skins].map((t) => [...t].sort((a, b) => a - b).join('+')).sort().join(' vs ');
}

async function main() {
  await test('seedAdvantageGames: the best seed partners the second, then the third', () => {
    const games = seedAdvantageGames([1, 2, 3, 4], new Map());
    assert.deepEqual(games.map(split), ['1+2 vs 3+4', '1+3 vs 2+4']);
  });

  await test('seedAdvantageGames: labels each game against the running side balance', () => {
    const games = seedAdvantageGames([1, 2, 3, 4], new Map([[1, 3]]));
    assert.ok(games[0].skins.includes(1), 'player 1, three SHIRTS games ahead, plays SKINS first');
  });

  await test('balancedGames: two different splits of the four, leaving out the most lopsided one', () => {
    const games = balancedGames(RATED, new Map());
    const splits = games.map(split);
    assert.notEqual(splits[0], splits[1]);
    assert.ok(!splits.includes('1+2 vs 3+4'), `the top two seeds team up: ${splits.join(', ')}`);
  });

  await test('balancedGames: the same ratings and balance give the same games', () => {
    assert.deepEqual(balancedGames(RATED, new Map()), balancedGames(RATED, new Map()));
  });

  await test('balancedGames: labels follow the career side balance', () => {
    for (const [balance, expected] of [[10, 'skins'], [-10, 'shirts']] as const) {
      const games = balancedGames(RATED, new Map([[3, balance]]));
      assert.ok(games.every((g) => g[expected].includes(3)), `player 3 at ${balance} plays ${expected} both games`);
    }
  });

  await test('balancedGames: refuses a pod without four players', () => {
    assert.throws(() => balancedGames(RATED.slice(0, 3), new Map()), /4 players/);
  });

  report();
}

await main();
