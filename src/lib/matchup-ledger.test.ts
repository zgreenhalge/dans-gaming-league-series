/**
 * The matchup ledger: appearances, recency, teammate and opponent pairs, repeat teammates and side
 * balance of a list of matches, with an optional roster that zero-seeds players who have not played.
 *
 * Run:  npx vitest run src/lib/matchup-ledger.test.ts
 */

import assert from 'node:assert/strict';
import { allPairs, buildLedger, pairCoverage } from './matchup-ledger';
import { pairKey } from './season-schedule';
import { test, report } from './test-support/miniTest';

const MATCHES: { shirts: [number, number]; skins: [number, number] }[] = [
  { shirts: [1, 2], skins: [3, 4] },
  { shirts: [1, 3], skins: [2, 5] },
  { shirts: [1, 2], skins: [4, 5] },
];

async function main() {
  await test('buildLedger: an empty list is an empty ledger', async () => {
    const ledger = buildLedger([]);
    assert.equal(ledger.appearances.size, 0);
    assert.equal(ledger.teammateCounts.size, 0);
    assert.equal(ledger.sideBalance.size, 0);
  });

  await test('buildLedger: counts appearances and remembers each player\'s latest match', async () => {
    const { appearances, lastPlayed } = buildLedger(MATCHES);
    assert.deepEqual([...appearances].sort(), [[1, 3], [2, 3], [3, 2], [4, 2], [5, 2]]);
    assert.deepEqual([...lastPlayed].sort(), [[1, 2], [2, 2], [3, 1], [4, 2], [5, 2]]);
  });

  await test('buildLedger: teammate and opponent pairs, and how often a pair has teamed', async () => {
    const ledger = buildLedger(MATCHES);
    assert.ok(ledger.teammateCounts.has(pairKey(3, 4)));
    assert.ok(!ledger.teammateCounts.has(pairKey(1, 4)));
    assert.ok(ledger.opponentPairs.has(pairKey(1, 4)));
    assert.equal(ledger.teammateCounts.get(pairKey(1, 2)), 2);
    assert.equal(ledger.teammateCounts.get(pairKey(2, 5)), 1);
    assert.equal(ledger.distinctTeammates.get(1), 2);
  });

  await test('buildLedger: side balance is Shirts matches minus Skins matches', async () => {
    const { sideBalance } = buildLedger(MATCHES);
    assert.deepEqual([...sideBalance].sort(), [[1, 3], [2, 1], [3, 0], [4, -2], [5, -2]]);
  });

  await test('buildLedger: a roster zero-seeds players who have not played', async () => {
    const ledger = buildLedger(MATCHES, { players: [1, 2, 3, 4, 5, 6] });
    assert.equal(ledger.appearances.get(6), 0);
    assert.equal(ledger.sideBalance.get(6), 0);
    assert.equal(ledger.distinctTeammates.get(6), 0);
    assert.ok(!ledger.lastPlayed.has(6));
  });

  await test('pairCoverage: lists the pairs never teamed, never opposed and never met', async () => {
    const ledger = buildLedger(MATCHES);
    const { unpartnered, unopposed, neverMet } = pairCoverage(ledger, allPairs([1, 2, 3, 4, 5, 6]));
    assert.equal(neverMet.length, 5, 'player 6 has met no one');
    assert.ok(neverMet.every(([a, b]) => a === 6 || b === 6));
    assert.ok(unpartnered.some(([a, b]) => a === 1 && b === 4), '1 and 4 only opposed');
    assert.ok(!unopposed.some(([a, b]) => a === 1 && b === 4));
    assert.deepEqual(pairCoverage(ledger, allPairs([1, 2, 3])).neverMet, []);
  });

  report();
}

await main();
