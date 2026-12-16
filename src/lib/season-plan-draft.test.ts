/**
 * The Schedule Lab plan → season draft adapter: matches are numbered in play order, a group week's
 * two games become one pod, idle players become byes, the result passes the draft validators, and a
 * plan with divisions is refused.
 *
 * Run:  npx vitest run src/lib/season-plan-draft.test.ts
 */

import assert from 'node:assert/strict';
import { fromEhog, SIGMA_DEFAULT } from './ehog';
import { buildFormatPlan, type FormatPlayer, type SeasonFormatSettings } from './season-format';
import { planDraftIssue, planToDraftWeeks } from './season-plan-draft';
import { strongestMetRequirement, validateDraftIntegrity } from './season-schedule-validation';
import { test, report } from './test-support/miniTest';

function players(n: number): FormatPlayer[] {
  return Array.from({ length: n }, (_, i) => {
    const ehog = 90 - (75 * i) / Math.max(1, n - 1);
    return { playerId: i + 1, mu: fromEhog(ehog, SIGMA_DEFAULT), sigma: SIGMA_DEFAULT, ehogRating: ehog };
  });
}

const BASE: SeasonFormatSettings = {
  weeks: 4,
  weekShape: 'match',
  divisions: 1,
  draftBasis: 'ehog',
  draftOrder: 'snake',
  tierSizes: null,
  halfwayShuffle: false,
  halfwayRedraft: 'win-rate',
  ehogBalance: true,
  seed: 1,
};

function planFor(n: number, settings: Partial<SeasonFormatSettings>) {
  const result = buildFormatPlan(players(n), { ...BASE, ...settings }, { effort: 0.2 });
  assert.ok(result.ok, JSON.stringify(result));
  return result.plan;
}

async function main() {
  await test('planToDraftWeeks: a match week keeps its games in order with no pods, and idle players are byes', async () => {
    const plan = planFor(7, { weeks: 5 });
    const weeks = planToDraftWeeks(plan);
    assert.equal(weeks.length, 5);
    weeks.forEach((w, i) => {
      assert.equal(w.week_number, i + 1);
      assert.deepEqual(w.matches.map((m) => m.match_number), w.matches.map((_, j) => j + 1));
      assert.ok(w.matches.every((m) => m.pod_number === null));
      assert.deepEqual(w.bye_player_ids, plan.weeks[i].divisions[0].idlePlayerIds);
    });
    assert.ok(weeks.some((w) => w.bye_player_ids.length > 0), '7 players leave someone idle in a week');
  });

  await test('planToDraftWeeks: a group week makes pods of two matches between the same four players', async () => {
    const weeks = planToDraftWeeks(planFor(8, { weeks: 4, weekShape: 'group' }));
    for (const w of weeks) {
      const pods = new Map<number, typeof w.matches>();
      for (const m of w.matches) {
        const pod = m.pod_number;
        assert.ok(pod != null);
        pods.set(pod, [...(pods.get(pod) ?? []), m]);
      }
      assert.ok(pods.size > 0);
      for (const matches of pods.values()) {
        assert.equal(matches.length, 2);
        const four = matches.map((m) => [...m.shirts, ...m.skins].sort((a, b) => a - b).join(','));
        assert.equal(four[0], four[1]);
      }
    }
  });

  await test('planToDraftWeeks: the weeks pass the draft integrity check against the planned roster', async () => {
    const roster = Array.from({ length: 10 }, (_, i) => i + 1);
    for (const weekShape of ['match', 'group'] as const) {
      const weeks = planToDraftWeeks(planFor(10, { weeks: 6, weekShape }));
      const result = validateDraftIntegrity(weeks, roster);
      assert.deepEqual(result.issues, [], weekShape);
    }
  });

  await test('strongestMetRequirement: names the strictest coverage the weeks meet', async () => {
    const roster = (n: number) => Array.from({ length: n }, (_, i) => i + 1);
    // 12 players in 3 weeks can't all meet; 7 players over a full season do.
    assert.equal(strongestMetRequirement(planToDraftWeeks(planFor(12, { weeks: 3 })), roster(12)), 'none');
    assert.notEqual(strongestMetRequirement(planToDraftWeeks(planFor(7, { weeks: 7 })), roster(7)), 'none');
  });

  await test('planDraftIssue: refuses a plan with more than one division', async () => {
    assert.equal(planDraftIssue(planFor(8, {})), null);
    assert.match(planDraftIssue(planFor(8, { divisions: 2 })) ?? '', /divisions/);
  });

  report();
}

await main();
