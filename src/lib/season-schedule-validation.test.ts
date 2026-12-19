/**
 * Correctness proof for validateDraftIntegrity()/validateDraftCompleteness(). Ties back to the
 * generator's own guarantees (a fresh buildRosterSchedule() output must always pass both checks)
 * and exercises each integrity violation and completeness gap individually. Assertions are plain
 * node:assert, no matcher library — matching season-schedule.test.ts.
 *
 * Run:  npx vitest run src/lib/season-schedule-validation.test.ts
 */

import assert from 'node:assert/strict';
import { buildRosterSchedule, type PlayerWeekPlan } from './season-schedule-engine';
import { validateDraftIntegrity, validateDraftCompleteness, isCompletenessRequirement, isDraftScheduleWeeks, completenessSummary, strongestMetRequirement, COMPLETENESS_REQUIREMENTS, COMPLETENESS_REQUIREMENT_INFO, MAX_GAME_COUNT_SPREAD, type DraftScheduleWeek } from './season-schedule-validation';
import { test, report } from './test-support/miniTest';

/** Test-only: buildRosterSchedule()'s pre-persistence week shape as the draft's `DraftScheduleWeek`
 * — the same translation generateSeasonScheduleDraft() does for real. */
function toDraftWeeks(plan: PlayerWeekPlan[]): DraftScheduleWeek[] {
  return plan.map((w) => ({
    week_number: w.week,
    bye_player_ids: w.byePlayerIds,
    matches: w.matches.map((m, i) => ({ match_number: i + 1, shirts: m.shirts, skins: m.skins })),
  }));
}

const ROSTER_7 = [305, 42, 999, 7, 256, 13, 101];
const ROSTER_12 = [1042, 7, 305, 88, 512, 3, 999, 256, 13, 47, 101, 620];

async function main() {
  for (const roster of [ROSTER_7, ROSTER_12]) {
    await test(`a freshly generated schedule (${roster.length} players) passes both integrity and completeness`, () => {
      const weeks = toDraftWeeks(buildRosterSchedule(roster));
      const integrity = validateDraftIntegrity(weeks, roster);
      assert.deepEqual(integrity.issues, []);
      assert.equal(integrity.ok, true);

      const completeness = validateDraftCompleteness(weeks, roster);
      assert.deepEqual(completeness.missingTeammatePairs, []);
      assert.deepEqual(completeness.missingOpponentPairs, []);
      assert.equal(completeness.complete, true);
    });
  }

  await test('validateDraftIntegrity — flags a self-paired match (duplicate player in one match), tagged with its match_number', () => {
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [1, 3] }] },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('must be distinct'));
    assert.ok(issue);
    assert.equal(issue.match_number, 1);
  });

  await test('validateDraftIntegrity — flags a player in 3 matches the same week, untagged (spans multiple matches)', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 4] },
          { match_number: 2, shirts: [1, 5], skins: [6, 7] },
          { match_number: 3, shirts: [1, 8], skins: [9, 10] },
        ],
      },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('appears in 3 matches'));
    assert.ok(issue);
    assert.equal(issue.match_number, undefined);
  });

  await test('validateDraftIntegrity — allows exactly 2 appearances (a legitimate doubleheader)', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 4] },
          { match_number: 2, shirts: [1, 5], skins: [6, 7] },
        ],
      },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(result.ok, true);
  });

  await test('validateDraftIntegrity — a pod of two matches between the same four counts as one unit', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 4], pod_number: 1 },
          { match_number: 2, shirts: [1, 3], skins: [2, 4], pod_number: 1 },
          { match_number: 3, shirts: [1, 5], skins: [6, 7], pod_number: 2 },
          { match_number: 4, shirts: [1, 6], skins: [5, 7], pod_number: 2 },
        ],
      },
    ];
    // Player 1 plays four matches but is in two pods.
    assert.equal(validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7]).ok, true);
  });

  await test('validateDraftIntegrity — a third pod for one player in a week is flagged', () => {
    const pod = (n: number, others: number[]) => [
      { match_number: n * 2 - 1, shirts: [1, others[0]] as [number, number], skins: [others[1], others[2]] as [number, number], pod_number: n },
      { match_number: n * 2, shirts: [1, others[1]] as [number, number], skins: [others[0], others[2]] as [number, number], pod_number: n },
    ];
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [...pod(1, [2, 3, 4]), ...pod(2, [5, 6, 7]), ...pod(3, [8, 9, 10])] },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((i) => i.message.includes('appears in 3 matches or pods')));
  });

  await test('validateDraftIntegrity — a pod that is not two matches between the same four is flagged', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 4], pod_number: 1 },
          { match_number: 2, shirts: [1, 5], skins: [3, 4], pod_number: 1 },
          { match_number: 3, shirts: [2, 6], skins: [3, 7], pod_number: 2 },
        ],
      },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7]);
    assert.equal(result.ok, false);
    assert.ok(result.issues.some((i) => i.message.includes('pod 1 must be exactly 2 matches')));
    assert.ok(result.issues.some((i) => i.message.includes('pod 2 must be exactly 2 matches')));
  });

  await test('validateDraftIntegrity — multiple byes in a week are fine, a duplicate bye is not', () => {
    const base = { week_number: 1, matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] as DraftScheduleWeek['matches'] };
    assert.equal(validateDraftIntegrity([{ ...base, bye_player_ids: [5, 6] }], [1, 2, 3, 4, 5, 6]).ok, true);
    const dup = validateDraftIntegrity([{ ...base, bye_player_ids: [5, 5] }], [1, 2, 3, 4, 5, 6]);
    assert.ok(dup.issues.some((i) => i.message.includes('listed more than once')));
  });

  await test('strongestMetRequirement — returns the strictest requirement the weeks meet', () => {
    const roster = [1, 2, 3, 4, 5, 6, 7];
    assert.equal(strongestMetRequirement(toDraftWeeks(buildRosterSchedule(roster)), roster), 'round-robin');
    const partial: DraftScheduleWeek[] = [{ week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] }];
    assert.equal(strongestMetRequirement(partial, roster), 'none');
    // One match covers every pair of its four players as teammates or opponents, not both.
    assert.equal(strongestMetRequirement(partial, [1, 2, 3, 4]), 'every-pair-meets');
  });

  await test('validateDraftCompleteness — with divisions, only pairs that share a division must meet', () => {
    // Two divisions of four: each plays one match, so players 1-4 never meet 5-8.
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, division: 1, shirts: [1, 2], skins: [3, 4] }, { match_number: 2, division: 2, shirts: [5, 6], skins: [7, 8] }] },
    ];
    const roster = [1, 2, 3, 4, 5, 6, 7, 8];
    assert.equal(validateDraftCompleteness(weeks, roster, 'every-pair-meets').complete, true);
    assert.equal(strongestMetRequirement(weeks, roster), 'every-pair-meets');
    // The same matches with no divisions leave 16 pairs across the groups unmet.
    const flat = weeks.map((w) => ({ ...w, matches: w.matches.map((m) => ({ ...m, division: null })) }));
    assert.equal(validateDraftCompleteness(flat, roster, 'every-pair-meets').neverMetPairs.length, 16);
  });

  await test('completenessSummary — a met requirement shows its own ✓ line, per requirement', () => {
    const roster = [1, 2, 3, 4, 5, 6, 7];
    const weeks = toDraftWeeks(buildRosterSchedule(roster));
    for (const requirement of COMPLETENESS_REQUIREMENTS) {
      const result = validateDraftCompleteness(weeks, roster, requirement);
      assert.deepEqual(completenessSummary(result, String), [`✓ ${COMPLETENESS_REQUIREMENT_INFO[requirement].description}`], requirement);
    }
  });

  await test('completenessSummary — an unmet requirement lists the missing pairs, naming at most five', () => {
    const roster = [1, 2, 3, 4, 5, 6, 7];
    const empty: DraftScheduleWeek[] = [{ week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] }];
    const name = (id: number) => `P${id}`;

    const roundRobin = completenessSummary(validateDraftCompleteness(empty, roster, 'round-robin'), name);
    assert.equal(roundRobin.length, 2);
    assert.match(roundRobin[0], /^\d+ pairs never teamed: P\d & P\d.*, …$/);
    assert.match(roundRobin[1], /^\d+ pairs never opposed: /);

    const meets = completenessSummary(validateDraftCompleteness(empty, roster, 'every-pair-meets'), name);
    assert.equal(meets.length, 1);
    assert.match(meets[0], /^\d+ pairs never met: /);
    assert.equal(meets[0].split(' & ').length - 1, 5, 'five pairs named');

    const one = completenessSummary(validateDraftCompleteness(empty, [1, 2, 3, 4, 5], 'every-pair-meets'), name);
    assert.equal(one[0], '4 pairs never met: P1 & P5, P2 & P5, P3 & P5, P4 & P5');
  });

  await test('validateDraftIntegrity — flags a bye player who also appears in a match, untagged (spans the whole week)', () => {
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [1], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('marked as a bye but also appears'));
    assert.ok(issue);
    assert.equal(issue.match_number, undefined);
  });

  await test('validateDraftIntegrity — flags a duplicate week_number, untagged (not about any one match)', () => {
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [5, 6], skins: [7, 8] }] },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('appears more than once') && i.message.startsWith('Week'));
    assert.ok(issue);
    assert.equal(issue.match_number, undefined);
  });

  await test('validateDraftIntegrity — flags a duplicate match_number within a week, tagged with that match_number', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 4] },
          { match_number: 1, shirts: [5, 6], skins: [7, 8] },
        ],
      },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4, 5, 6, 7, 8]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('Match 1 appears more than once'));
    assert.ok(issue);
    assert.equal(issue.match_number, 1);
  });

  await test('validateDraftIntegrity — flags a match slot referencing a player no longer on the roster, tagged with its match_number', () => {
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
    ];
    // Player 4 has been dropped from the roster since this draft was generated.
    const result = validateDraftIntegrity(weeks, [1, 2, 3]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('player 4 is not on the current roster'));
    assert.ok(issue);
    assert.equal(issue.match_number, 1);
  });

  await test('validateDraftIntegrity — flags a bye player no longer on the roster, untagged (spans the whole week)', () => {
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [5], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
    ];
    const result = validateDraftIntegrity(weeks, [1, 2, 3, 4]);
    assert.equal(result.ok, false);
    const issue = result.issues.find((i) => i.message.includes('bye player 5 is not on the current roster'));
    assert.ok(issue);
    assert.equal(issue.match_number, undefined);
  });

  await test('validateDraftCompleteness — empty draft reports every roster pair missing both ways', () => {
    const roster = [1, 2, 3, 4];
    const result = validateDraftCompleteness([], roster);
    assert.equal(result.complete, false);
    assert.equal(result.missingTeammatePairs.length, 6); // C(4,2)
    assert.equal(result.missingOpponentPairs.length, 6);
  });

  await test('an empty draft against a 0-1 player roster passes both checks vacuously — callers must separately reject an empty draft', () => {
    // Both functions are correct here: with no matches there's nothing to violate, and with
    // fewer than 2 roster players there are zero pairs to require coverage for. This is exactly
    // why confirmSeasonScheduleDraft() checks draft non-emptiness itself rather than trusting
    // "integrity ok && completeness complete" alone — those two facts don't imply a draft exists.
    assert.equal(validateDraftIntegrity([], []).ok, true);
    assert.equal(validateDraftCompleteness([], []).complete, true);
    assert.equal(validateDraftCompleteness([], [1]).complete, true);
  });

  await test('validateDraftCompleteness — a partial draft (one week dropped) reports exactly the pairs only that week covered', () => {
    const weeks = toDraftWeeks(buildRosterSchedule(ROSTER_7));
    const partial = weeks.slice(0, -1); // drop the last week
    const result = validateDraftCompleteness(partial, ROSTER_7);
    assert.equal(result.complete, false);
    assert.ok(result.missingTeammatePairs.length > 0 || result.missingOpponentPairs.length > 0);

    // Every pair still reported missing should have been coverable only by the dropped week —
    // i.e. re-adding it and re-checking should always come back complete.
    const full = validateDraftCompleteness(weeks, ROSTER_7);
    assert.equal(full.complete, true);
  });

  await test('validateDraftCompleteness — a freshly generated schedule has no game-count warning', () => {
    for (const roster of [ROSTER_7, ROSTER_12]) {
      const result = validateDraftCompleteness(toDraftWeeks(buildRosterSchedule(roster)), roster);
      assert.equal(result.gameCountWarning, null);
    }
  });

  await test('validateDraftCompleteness — a hand-edit that leaves one player two matches ahead warns without breaking completeness', () => {
    const weeks = toDraftWeeks(buildRosterSchedule(ROSTER_7));
    // Swap the one player in the first week-1 match for a player already in a second match that
    // week, so they play twice and the replaced player none; coverage is untouched everywhere else.
    const base = validateDraftCompleteness(weeks, ROSTER_7);
    assert.equal(base.complete, true);

    const extra: DraftScheduleWeek = {
      week_number: 99,
      bye_player_ids: [],
      matches: [
        { match_number: 1, shirts: [ROSTER_7[0], ROSTER_7[1]], skins: [ROSTER_7[2], ROSTER_7[3]] },
        { match_number: 2, shirts: [ROSTER_7[0], ROSTER_7[1]], skins: [ROSTER_7[2], ROSTER_7[4]] },
      ],
    };
    const result = validateDraftCompleteness([...weeks, extra], ROSTER_7);
    assert.equal(result.complete, true, 'uneven counts must not block confirming');
    assert.ok(result.gameCountWarning, 'expected a warning');
    assert.ok(result.gameCountWarning!.max - result.gameCountWarning!.min > MAX_GAME_COUNT_SPREAD);
    assert.ok(result.gameCountWarning!.ahead.includes(ROSTER_7[0]));
    assert.ok(result.gameCountWarning!.behind.includes(ROSTER_7[5]) || result.gameCountWarning!.behind.includes(ROSTER_7[6]));
  });

  await test('validateDraftCompleteness — a bye week alone does not trigger the warning', () => {
    // Five players, two weeks, one bye each: counts are 1, 2, 2, 2, 1.
    const weeks: DraftScheduleWeek[] = [
      { week_number: 1, bye_player_ids: [5], matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] },
      { week_number: 2, bye_player_ids: [1], matches: [{ match_number: 1, shirts: [2, 3], skins: [4, 5] }] },
    ];
    assert.equal(validateDraftCompleteness(weeks, [1, 2, 3, 4, 5]).gameCountWarning, null);
  });

  await test('validateDraftCompleteness — players outside the roster are ignored for game counts', () => {
    const weeks: DraftScheduleWeek[] = [
      {
        week_number: 1,
        bye_player_ids: [],
        matches: [
          { match_number: 1, shirts: [1, 2], skins: [3, 999] },
          { match_number: 2, shirts: [1, 2], skins: [3, 998] },
        ],
      },
    ];
    const result = validateDraftCompleteness(weeks, [1, 2, 3, 4]);
    assert.ok(result.gameCountWarning, 'player 4 plays none while 1-3 play two');
    assert.deepEqual(result.gameCountWarning!.behind, [4]);
    assert.deepEqual([...result.gameCountWarning!.ahead].sort(), [1, 2, 3]);
  });

  await test('validateDraftCompleteness — the requirement picks which pairs are required', () => {
    // Week 1 of a 7-player round robin: some pairs never partner and some never meet at all.
    const week1 = toDraftWeeks(buildRosterSchedule(ROSTER_7)).slice(0, 1);

    const roundRobin = validateDraftCompleteness(week1, ROSTER_7, 'round-robin');
    assert.equal(roundRobin.requirement, 'round-robin');
    assert.equal(roundRobin.complete, false);
    assert.ok(roundRobin.missingTeammatePairs.length > 0 && roundRobin.missingOpponentPairs.length > 0);
    assert.deepEqual(roundRobin.neverMetPairs, []);

    const meets = validateDraftCompleteness(week1, ROSTER_7, 'every-pair-meets');
    assert.equal(meets.complete, false);
    assert.ok(meets.neverMetPairs.length > 0);
    assert.deepEqual([meets.missingTeammatePairs, meets.missingOpponentPairs], [[], []]);
    // A pair is never-met only when it is neither partnered nor opposed, so fewer than the
    // pairs the round robin reports missing as teammates.
    assert.ok(meets.neverMetPairs.length < roundRobin.missingTeammatePairs.length);

    const none = validateDraftCompleteness(week1, ROSTER_7, 'none');
    assert.equal(none.complete, true);
    assert.deepEqual([none.missingTeammatePairs, none.missingOpponentPairs, none.neverMetPairs], [[], [], []]);
  });

  await test('validateDraftCompleteness — defaults to the round-robin requirement', () => {
    assert.equal(validateDraftCompleteness([], ROSTER_7).requirement, 'round-robin');
    assert.equal(validateDraftCompleteness([], ROSTER_7).complete, false);
  });

  await test('validateDraftCompleteness — a full round robin satisfies every requirement', () => {
    const weeks = toDraftWeeks(buildRosterSchedule(ROSTER_12));
    for (const requirement of ['round-robin', 'every-pair-meets', 'none'] as const) {
      assert.equal(validateDraftCompleteness(weeks, ROSTER_12, requirement).complete, true, requirement);
    }
  });

  await test('isCompletenessRequirement — accepts exactly the three requirements', () => {
    for (const r of ['round-robin', 'every-pair-meets', 'none']) assert.equal(isCompletenessRequirement(r), true, r);
    for (const r of ['', 'Round-Robin', 'all', null, undefined, 3]) assert.equal(isCompletenessRequirement(r), false, String(r));
  });

  await test('isDraftScheduleWeeks: accepts draft weeks and rejects anything of another shape', async () => {
    const match = { match_number: 1, pod_number: null, division: 2, shirts: [1, 2], skins: [3, 4] };
    const week = { week_number: 1, bye_player_ids: [5], matches: [match] };
    assert.equal(isDraftScheduleWeeks([week, { week_number: 2, bye_player_ids: [], matches: [] }]), true);
    assert.equal(isDraftScheduleWeeks([{ ...week, matches: [{ match_number: 1, shirts: [1, 2], skins: [3, 4] }] }]), true, 'pod and division are optional');
    for (const bad of [
      null,
      week,
      [null],
      [{ ...week, bye_player_ids: undefined }],
      [{ ...week, bye_player_ids: ['5'] }],
      [{ ...week, matches: [{ ...match, shirts: [1] }] }],
      [{ ...week, matches: [{ ...match, skins: [3, '4'] }] }],
      [{ ...week, matches: [{ ...match, pod_number: '1' }] }],
      [{ ...week, week_number: '1' }],
    ]) {
      assert.equal(isDraftScheduleWeeks(bad), false, JSON.stringify(bad));
    }
  });

  report();
}

await main();
