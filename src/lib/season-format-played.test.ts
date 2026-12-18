/**
 * Planning the rest of a season from the stages already played: the played stages stay as they were,
 * the new weeks continue the numbering, each later stage drafts its divisions from the real records
 * so far, and the new weeks avoid repeating the played weeks' teammate pairs. Stepping a season
 * stage by stage works the same at every boundary.
 *
 * Run:  npx vitest run src/lib/season-format-played.test.ts
 */

import assert from 'node:assert/strict';
import { buildFormatPlan, type FormatPlan, type FormatRecord, type PlayedStages } from './season-format';
import { buildLedger } from './matchup-ledger';
import { BASE_FORMAT_SETTINGS, formatPlanFor, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';

const PLAYERS = ratedPlayers(12);
const SETTINGS = { ...BASE_FORMAT_SETTINGS, weeks: 6, divisions: 2, stages: 2 };

/** The first `count` stages of a planned season as played, with the given records. */
function playedFrom(plan: FormatPlan, count: number, records: Map<number, FormatRecord>): PlayedStages {
  return {
    stages: plan.stages.slice(0, count).map((stage) => ({ divisions: stage.divisions, weeks: plan.weeks.filter((w) => w.stage === stage.stage) })),
    records,
  };
}

/** Players 1-6 won every game, 7-12 lost every game, whatever the plan said. */
const RECORDS = new Map(PLAYERS.map((p) => [p.playerId, p.playerId <= 6 ? { wins: 3, losses: 0 } : { wins: 0, losses: 3 }]));

async function main() {
  const base = formatPlanFor(12, SETTINGS);

  await test('played stages: stay as they were and the plan continues their numbering', async () => {
    const played = playedFrom(base, 1, RECORDS);
    const before = structuredClone(played.stages[0].weeks);
    const result = buildFormatPlan(PLAYERS, SETTINGS, { effort: 0.2, played });
    assert.ok(result.ok);
    const { plan } = result;
    assert.deepEqual(plan.weeks.slice(0, 3), before, 'the played games keep their sides');
    assert.deepEqual(plan.weeks.map((w) => w.week), [1, 2, 3, 4, 5, 6]);
    assert.deepEqual(plan.weeks.slice(3).map((w) => w.stage), [2, 2, 2]);
    assert.deepEqual(plan.stages[0].divisions, played.stages[0].divisions);
  });

  await test('played stages: the next stage drafts from the real records', async () => {
    const result = buildFormatPlan(PLAYERS, SETTINGS, { effort: 0.2, played: playedFrom(base, 1, RECORDS) });
    assert.ok(result.ok);
    const stage = result.plan.stages[1];
    assert.equal(stage.draftedBy, 'season-win-rate');
    assert.deepEqual(stage.records, Object.fromEntries(RECORDS));
    // A snake over a perfect split gives each division three of the six winners.
    for (const division of stage.divisions) assert.equal(division.filter((id) => id <= 6).length, 3);
  });

  await test('played stages: the new weeks avoid teammate pairs the played weeks already made', async () => {
    const oneDivision = { ...BASE_FORMAT_SETTINGS, weeks: 6, stages: 2 };
    const full = formatPlanFor(12, oneDivision);
    const playedGames = full.weeks.filter((w) => w.stage === 1).flatMap((w) => w.divisions.flatMap((d) => d.games));
    const playedPairs = new Set(buildLedger(playedGames).teammateCounts.keys());
    const result = buildFormatPlan(PLAYERS, oneDivision, { effort: 0.5, played: playedFrom(full, 1, new Map()) });
    assert.ok(result.ok);
    const newGames = result.plan.weeks.filter((w) => w.stage === 2).flatMap((w) => w.divisions.flatMap((d) => d.games));
    const repeats = [...buildLedger(newGames).teammateCounts.keys()].filter((k) => playedPairs.has(k)).length;
    assert.ok(repeats <= 1, `${repeats} played teammate pairs repeated`);
  });

  await test('played stages: settings changed after a stage re-split only the weeks it leaves', async () => {
    const played = playedFrom(base, 1, RECORDS);
    const stageWeeks = (settings: typeof SETTINGS) => {
      const result = buildFormatPlan(PLAYERS, settings, { effort: 0.2, played });
      assert.ok(result.ok);
      return result.plan.stages.map((stage) => stage.lastWeek - stage.firstWeek + 1);
    };
    assert.deepEqual(stageWeeks({ ...SETTINGS, weeks: 7 }), [3, 4], 'an extra week goes to the next stage');
    assert.deepEqual(stageWeeks({ ...SETTINGS, weeks: 8, stages: 3 }), [3, 3, 2], 'more stages split what stage 1 leaves');
    assert.deepEqual(stageWeeks({ ...SETTINGS, weeks: 5 }), [3, 2], 'fewer weeks shorten the next stage');
  });

  await test('played stages: a setting changed after a stage applies to the next stage only', async () => {
    const played = playedFrom(base, 1, RECORDS);
    const result = buildFormatPlan(PLAYERS, { ...SETTINGS, divisions: 3, draftOrder: 'straight' }, { effort: 0.2, played });
    assert.ok(result.ok);
    assert.equal(result.plan.stages[0].divisions.length, 2, 'the played stage keeps its two divisions');
    assert.equal(result.plan.stages[1].divisions.length, 3);
  });

  await test('played stages: a three-stage season steps stage by stage', async () => {
    const settings = { ...SETTINGS, weeks: 9, stages: 3 };
    const planned = formatPlanFor(12, settings);
    assert.deepEqual(planned.stages.map((s) => s.lastWeek - s.firstWeek + 1), [3, 3, 3]);
    // After stage 1, then after stage 2: each call keeps what was played and plans the rest.
    for (const playedCount of [1, 2]) {
      const result = buildFormatPlan(PLAYERS, settings, { effort: 0.2, played: playedFrom(planned, playedCount, RECORDS) });
      assert.ok(result.ok, `${playedCount} played`);
      assert.equal(result.plan.stages.length, 3);
      assert.deepEqual(result.plan.stages.slice(0, playedCount).map((s) => s.divisions), planned.stages.slice(0, playedCount).map((s) => s.divisions));
      assert.equal(result.plan.stages[playedCount].draftedBy, 'season-win-rate');
      assert.deepEqual(result.plan.weeks.map((w) => w.week), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    }
  });

  await test('played stages: none, or every stage, is refused', async () => {
    for (const count of [0, 2]) {
      const result = buildFormatPlan(PLAYERS, SETTINGS, { effort: 0.2, played: playedFrom(base, count, RECORDS) });
      assert.equal(result.ok, false, `${count} played stages`);
    }
  });

  /** Games each of `ids` plays in the weeks of `plan` that are in stage `stage`. */
  const stageGames = (plan: FormatPlan, stage: number, ids: number[]) => {
    const games = plan.weeks.filter((w) => w.stage === stage).flatMap((w) => w.divisions.flatMap((d) => d.games));
    const counts = buildLedger(games, { players: ids }).appearances;
    return ids.map((id) => counts.get(id)!);
  };
  const UNEVEN = { ...BASE_FORMAT_SETTINGS, weeks: 6, stages: 2 };

  await test('played stages: a player with fewer played games gets more in the next stage', async () => {
    const played = playedFrom(formatPlanFor(8, UNEVEN), 1, new Map());
    const result = buildFormatPlan(ratedPlayers(9), UNEVEN, { effort: 0.5, played });
    assert.ok(result.ok);
    const [others, newcomer] = [stageGames(result.plan, 2, [1, 2, 3, 4, 5, 6, 7, 8]), stageGames(result.plan, 2, [9])[0]];
    assert.ok(newcomer > Math.max(...others), `the newcomer plays ${newcomer} against ${others.join(',')}`);
  });

  await test('played stages: a game with a player who has left still counts for the others', async () => {
    const played = playedFrom(formatPlanFor(9, UNEVEN), 1, new Map());
    const roster = [...ratedPlayers(8), { ...ratedPlayers(9)[8], playerId: 10 }];
    const result = buildFormatPlan(roster, UNEVEN, { effort: 0.5, played });
    assert.ok(result.ok);
    const stillIn = [1, 2, 3, 4, 5, 6, 7, 8];
    const [others, newcomer] = [stageGames(result.plan, 2, stillIn), stageGames(result.plan, 2, [10])[0]];
    assert.ok(newcomer > Math.max(...others), `the newcomer plays ${newcomer} against ${others.join(',')}`);
    assert.ok(Math.max(...others) - Math.min(...others) <= 1, `those still in play ${others.join(',')}`);
  });

  await test('stages: a single division can be staged, re-drafting to the same division', async () => {
    const settings = { ...BASE_FORMAT_SETTINGS, weeks: 4, stages: 2, stageRedraft: 'new-pairings' as const };
    const plan = formatPlanFor(8, settings);
    assert.equal(plan.stages.length, 2);
    assert.deepEqual([...plan.stages[1].divisions[0]].sort((a, b) => a - b), [1, 2, 3, 4, 5, 6, 7, 8]);
  });

  report();
}

await main();
