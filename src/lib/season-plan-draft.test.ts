/**
 * The Schedule Lab plan → season draft adapter: matches are numbered in play order, a group week's
 * two games become one pod, idle players become byes, the result passes the draft validators, a plan
 * with divisions numbers each match's division, and one stage's weeks can be taken on their own.
 *
 * Run:  npx vitest run src/lib/season-plan-draft.test.ts
 */

import assert from 'node:assert/strict';
import { formatPlanFor as planFor } from './test-support/formatPlanFixtures';
import { planToDraftWeeks, stageDraftWeeks } from './season-plan-draft';
import { strongestMetRequirement, validateDraftIntegrity } from './season-schedule-validation';
import { test, report } from './test-support/miniTest';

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

  await test('planToDraftWeeks: a plan with divisions numbers each match\'s division, a single division none', async () => {
    assert.ok(planToDraftWeeks(planFor(8, {})).every((w) => w.matches.every((m) => m.division === null)));
    const divided = planToDraftWeeks(planFor(8, { divisions: 2 }));
    const used = new Set(divided.flatMap((w) => w.matches.map((m) => m.division)));
    assert.deepEqual([...used].sort(), [1, 2]);
  });

  await test('stageDraftWeeks: each stage\'s weeks, which together are the whole plan', async () => {
    const plan = planFor(8, { weeks: 7, stages: 3 });
    const stages = plan.stages.map((_, i) => stageDraftWeeks(plan, i));
    assert.deepEqual(stages.map((weeks) => weeks.map((w) => w.week_number)), [[1, 2, 3], [4, 5], [6, 7]]);
    assert.deepEqual(stages.flat(), planToDraftWeeks(plan));
  });

  report();
}

await main();
