/**
 * The format planner's seed: with each player's career Shirts/Skins balance, a plan labels sides to
 * even out the career total, not just its own games; with earlier matches (a scrim night's), it
 * avoids their repeated teammates and gives those who played more fewer games; without a seed (or
 * with an empty one) the plan is the same as before.
 *
 * Run:  npx vitest run src/lib/season-format-seed.test.ts
 */

import assert from 'node:assert/strict';
import { buildFormatPlan } from './season-format';
import { buildLedger } from './matchup-ledger';
import { balanceCost } from './season-schedule';
import { BASE_FORMAT_SETTINGS, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';

const PLAYERS = ratedPlayers(8);
const SETTINGS = { ...BASE_FORMAT_SETTINGS, weeks: 6 };
const OPTIONS = { effort: 0.5 };

function build(sideBalance?: Map<number, number>) {
  const result = buildFormatPlan(PLAYERS, SETTINGS, { ...OPTIONS, seed: sideBalance ? { sideBalance } : undefined });
  assert.ok(result.ok);
  return result.plan;
}

/** The worst Shirts/Skins imbalance once the plan's games are added to the career `seed`. */
function worstImbalance(plan: ReturnType<typeof build>, seed: Map<number, number>): number {
  const games = plan.weeks.flatMap((w) => w.divisions.flatMap((d) => d.games));
  const total = new Map(seed);
  for (const [id, delta] of buildLedger(games).sideBalance) total.set(id, (total.get(id) ?? 0) + delta);
  return balanceCost(total).worst;
}

async function main() {
  await test('seed side balance: the plan\'s sides pull a skewed career back toward even', async () => {
    // Players 1-4 have mostly been Shirts, 5-8 mostly Skins.
    const career = new Map(PLAYERS.map((p) => [p.playerId, p.playerId <= 4 ? 5 : -5]));
    const unseeded = worstImbalance(build(), career);
    const seeded = worstImbalance(build(career), career);
    assert.ok(seeded < unseeded, `seeded ${seeded} should be below unseeded ${unseeded}`);
  });

  await test('seed side balance: none, or an empty one, leaves the plan unchanged', async () => {
    const base = JSON.stringify(build());
    assert.equal(JSON.stringify(build(new Map())), base);
  });

  await test('seed matches: the plan avoids teammate pairs the earlier matches already made', async () => {
    const earlier = [
      { shirts: [1, 2] as [number, number], skins: [3, 4] as [number, number] },
      { shirts: [1, 3] as [number, number], skins: [2, 4] as [number, number] },
      { shirts: [1, 4] as [number, number], skins: [2, 3] as [number, number] },
    ];
    const old = new Set(['1:2', '1:3', '1:4', '2:3', '2:4', '3:4']);
    const repeats = (matches?: typeof earlier) => {
      const result = buildFormatPlan(PLAYERS, { ...BASE_FORMAT_SETTINGS, weeks: 4 }, { ...OPTIONS, seed: matches ? { matches } : undefined });
      assert.ok(result.ok);
      const games = result.plan.weeks.flatMap((w) => w.divisions.flatMap((d) => d.games));
      return [...buildLedger(games).teammateCounts.keys()].filter((k) => old.has(k)).length;
    };
    const unseeded = repeats();
    assert.ok(unseeded > 0, 'the fixture only means something if an unseeded plan repeats them');
    assert.equal(repeats(earlier), 0);
  });

  await test('seed matches: players who already played more get fewer games', async () => {
    const players = ratedPlayers(10);
    const earlier = [1, 2, 3].flatMap(() => [
      { shirts: [1, 2] as [number, number], skins: [3, 4] as [number, number] },
      { shirts: [1, 3] as [number, number], skins: [2, 4] as [number, number] },
    ]);
    const result = buildFormatPlan(players, { ...BASE_FORMAT_SETTINGS, weeks: 3 }, { ...OPTIONS, seed: { matches: earlier } });
    assert.ok(result.ok);
    const { appearances } = buildLedger(
      result.plan.weeks.flatMap((w) => w.divisions.flatMap((d) => d.games)),
      { players: players.map((p) => p.playerId) },
    );
    const busy = [1, 2, 3, 4].map((id) => appearances.get(id)!);
    const rested = [5, 6, 7, 8, 9, 10].map((id) => appearances.get(id)!);
    assert.ok(Math.max(...busy) < Math.min(...rested), `busy ${busy} should sit below rested ${rested}`);
  });

  await test('seed matches: none, or an empty list, leaves the plan unchanged', async () => {
    const base = JSON.stringify(build());
    const result = buildFormatPlan(PLAYERS, SETTINGS, { ...OPTIONS, seed: { matches: [] } });
    assert.equal(JSON.stringify(result.ok && result.plan), base);
  });

  report();
}

await main();
