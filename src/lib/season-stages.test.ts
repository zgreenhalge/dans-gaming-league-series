/**
 * A season's real weeks read as the stages already played: matches placed by division, pods as
 * groups, byes in their player's division, and a win-loss record per player over played matches.
 *
 * Run:  npx vitest run src/lib/season-stages.test.ts
 */

import assert from 'node:assert/strict';
import { buildFormatPlan } from './season-format';
import { PlayedStagesError, playedStagesFromSchedule } from './season-stages';
import type { MatchWithRoster, WeekWithMatches } from './stage-types';
import { BASE_FORMAT_SETTINGS, formatPlanFor, ratedPlayers } from './test-support/formatPlanFixtures';
import { test, report } from './test-support/miniTest';

const stat = (player_id: number, faction: 'SHIRTS' | 'SKINS', is_win: boolean) => ({ player_id, faction, is_win }) as MatchWithRoster['shirts_stats'][number];

/** One played match: shirts beat skins 13-5 (or lose, with `shirtsWin` false). */
function match(match_number: number, shirts: [number, number], skins: [number, number], extra: Partial<MatchWithRoster> = {}, shirtsWin = true): MatchWithRoster {
  const player = (player_id: number) => ({ player_id, player_name: `P${player_id}` });
  return {
    match_number,
    final_score: shirtsWin ? '13-5' : '5-13',
    pre_match_win_prob: 0.6,
    pod_number: null,
    division: null,
    shirts: shirts.map(player),
    skins: skins.map(player),
    shirts_stats: shirts.map((id) => stat(id, 'SHIRTS', shirtsWin)),
    skins_stats: skins.map((id) => stat(id, 'SKINS', !shirtsWin)),
    ...extra,
  } as unknown as MatchWithRoster;
}

const week = (week_number: number, matches: MatchWithRoster[], byes: number[] = []): WeekWithMatches =>
  ({ week_number, matches, byes: byes.map((player_id) => ({ player_id, player_name: `P${player_id}` })) }) as unknown as WeekWithMatches;

async function main() {
  await test('playedStagesFromSchedule: places matches by division, with pods as groups and byes by division', async () => {
    const schedule = [
      week(1, [match(1, [1, 2], [3, 4], { division: 1, pod_number: 1 }), match(2, [1, 3], [2, 4], { division: 1, pod_number: 1 }), match(3, [5, 6], [7, 8], { division: 2 })]),
      week(2, [match(1, [5, 7], [6, 8], { division: 2 })], [1]),
    ];
    const { stages } = playedStagesFromSchedule(schedule, [2]);
    assert.equal(stages.length, 1);
    assert.deepEqual(stages[0].divisions.map((d) => [...d].sort((a, b) => a - b)), [[1, 2, 3, 4], [5, 6, 7, 8]]);
    const [week1, week2] = stages[0].weeks;
    assert.deepEqual(week1.divisions[0].games.map((g) => g.group), [1, 1]);
    assert.deepEqual(week1.divisions[1].games.map((g) => g.group), [null]);
    assert.equal(week1.divisions[0].games[0].shirtsWinProb, 0.6);
    assert.deepEqual(week2.divisions[0].idlePlayerIds, [1]);
    assert.deepEqual(week2.divisions[1].idlePlayerIds, []);
    assert.equal(week2.stage, 1);
  });

  await test('playedStagesFromSchedule: a bye-only player keeps the division they had, or is refused when it is unknown', async () => {
    const stage1 = week(1, [match(1, [1, 2], [3, 4], { division: 1 }), match(2, [5, 6], [7, 8], { division: 2 })]);
    const kept = playedStagesFromSchedule([stage1, week(2, [match(1, [5, 6], [7, 8], { division: 2 })], [1])], [1, 1]);
    assert.deepEqual(kept.stages[1].divisions.map((d) => [...d].sort((a, b) => a - b)), [[1], [5, 6, 7, 8]]);
    assert.throws(() => playedStagesFromSchedule([week(1, [match(1, [1, 2], [3, 4], { division: 1 }), match(2, [5, 6], [7, 8], { division: 2 })], [9])], [1]), (err) => err instanceof PlayedStagesError && /division is unknown/.test(err.message));
  });

  await test('playedStagesFromSchedule: counts a win or loss per player over played matches only', async () => {
    const unplayed = match(2, [1, 2], [3, 4], { final_score: null });
    const schedule = [week(1, [match(1, [1, 2], [3, 4]), unplayed]), week(2, [match(1, [1, 3], [2, 4], {}, false)])];
    const { records } = playedStagesFromSchedule(schedule, [1, 1]);
    assert.deepEqual(records.get(1), { wins: 1, losses: 1 });
    assert.deepEqual(records.get(3), { wins: 0, losses: 2 });
  });

  await test('playedStagesFromSchedule: a stage needing more weeks than the season has is refused', async () => {
    assert.throws(() => playedStagesFromSchedule([week(1, [])], [2]), (err) => err instanceof PlayedStagesError && /needs 2 weeks/.test(err.message));
  });

  await test('playedStagesFromSchedule: a plan read back from real weeks continues like the plan itself', async () => {
    const settings = { ...BASE_FORMAT_SETTINGS, weeks: 4, divisions: 2, stages: 2 };
    const plan = formatPlanFor(12, settings);
    // The plan's first stage as the matches a season would hold.
    const schedule = plan.weeks
      .filter((w) => w.stage === 1)
      .map((w) =>
        week(
          w.week,
          w.divisions.flatMap((d) => d.games.map((g, i) => match(i + 1, g.shirts, g.skins, { division: d.division, pod_number: g.group }))),
          w.divisions.flatMap((d) => d.idlePlayerIds),
        ),
      );
    const played = playedStagesFromSchedule(schedule, [2]);
    assert.deepEqual(played.stages[0].divisions.map((d) => [...d].sort((a, b) => a - b)), plan.stages[0].divisions.map((d) => [...d].sort((a, b) => a - b)));
    const next = buildFormatPlan(ratedPlayers(12), settings, { effort: 0.2, played });
    assert.ok(next.ok);
    assert.deepEqual(next.plan.weeks.map((w) => w.week), [1, 2, 3, 4]);
    assert.equal(next.plan.stages[1].draftedBy, 'season-win-rate');
  });

  report();
}

await main();
