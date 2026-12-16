/**
 * The format planner's side-balance seed: with each player's career Shirts/Skins balance, a plan
 * labels sides to even out the career total, not just its own games; without one (or with an empty
 * one) the plan is the same as before.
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

  report();
}

await main();
