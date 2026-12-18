/**
 * Plans and stores the next stage of a regular season that is already under way. The season's real
 * weeks are the stages played so far (`playedStagesFromSchedule()`), `buildFormatPlan()` drafts and
 * plans the stage after them from the real records, and `appendSeasonWeeks()` adds those weeks to
 * the season with the `append_season_weeks()` DB function. Planning is separate from storing so a
 * caller can show the plan before committing it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { buildFormatPlan, playedStageCount, stageLengths, type SeasonFormatSettings } from './season-format';
import { planToDraftWeeks } from './season-plan-draft';
import { PlayedStagesError, playedStagesFromSchedule } from './season-stages';
import { toDraftWeeksPayload } from './season-schedule-draft-engine';
import { validateDraftIntegrity, type DraftScheduleWeek, type ValidationIssue } from './season-schedule-validation';
import { getSideBalance, pickPlayers, getPlayersById, getRatedPlayers, getSeasonRoster, getSeasonSchedule } from './queries';
import { recordOpsError, clearOpsError } from './ops-errors';
import { isPlayedScore } from './util';

export type NextStagePlan =
  | { ok: false; issues: string[] }
  /** The weeks after the played stages, as the draft shape `appendSeasonWeeks()` stores. */
  | { ok: true; weeks: DraftScheduleWeek[] };

/** The plan for the stage after the ones `seasonId` has played, from its real weeks. `settings` are
 * the ones the season was planned with (`seasons.format_settings`): the season's weeks must end on a
 * stage's last week (`playedStageCount()`) and be numbered 1 to that count, with every match of them
 * scored. */
export async function planNextStage(seasonId: number, settings: SeasonFormatSettings): Promise<NextStagePlan> {
  const [schedule, roster, allPlayers] = await Promise.all([getSeasonSchedule(seasonId), getSeasonRoster(seasonId), getPlayersById()]);

  const playedStages = playedStageCount(settings, schedule.length);
  if (playedStages === null) {
    return { ok: false, issues: [`The season has ${schedule.length} weeks, which doesn't end a stage of its settings (stages end at weeks ${stageEnds(settings).join(', ')}).`] };
  }
  if (playedStages >= stageLengths(settings).length) {
    return { ok: false, issues: ['Every stage of the season is already planned.'] };
  }
  const stageWeekCounts = stageLengths(settings).slice(0, playedStages);
  const playedWeeks = schedule.length;

  const weekNumbers = schedule.map((w) => w.week_number);
  if (weekNumbers.some((number, i) => number !== i + 1)) {
    return { ok: false, issues: [`The next stage continues from week ${playedWeeks}, but the season's weeks are numbered ${weekNumbers.join(', ')}.`] };
  }
  const unscored = schedule.flatMap((w) => w.matches).filter((m) => !isPlayedScore(m.final_score)).length;
  if (unscored > 0) {
    return { ok: false, issues: [`The first ${playedStages} stages still have ${unscored} unscored match(es); score or remove them before planning the next stage.`] };
  }

  const rosterIds = roster.map((r) => r.player_id);
  const [players, sideBalance] = await Promise.all([
    getRatedPlayers(pickPlayers(allPlayers, rosterIds)),
    getSideBalance(rosterIds, { includeUnplayedInSeasonId: seasonId }),
  ]);

  let played;
  try {
    played = playedStagesFromSchedule(schedule, stageWeekCounts);
  } catch (err) {
    if (err instanceof PlayedStagesError) return { ok: false, issues: [err.message] };
    throw err;
  }
  const result = buildFormatPlan(players, settings, { played, seed: { sideBalance } });
  if (!result.ok) return result;

  // Only the next stage is stored: each later stage is drafted from the results of the one before.
  const nextStageEnd = playedWeeks + stageLengths(settings)[playedStages];
  const weeks = planToDraftWeeks(result.plan).filter((w) => w.week_number > playedWeeks && w.week_number <= nextStageEnd);
  return { ok: true, weeks };
}

/** The last week of each stage, for messages. */
function stageEnds(settings: SeasonFormatSettings): number[] {
  let total = 0;
  return stageLengths(settings).map((count) => (total += count));
}

export type AppendResult =
  | { status: 'invalid'; issues: ValidationIssue[] }
  | { status: 'not-materialized' }
  | { status: 'week-number-conflict'; lastWeekNumber: number }
  | { status: 'appended'; weeksCreated: number; matchesCreated: number };

type AppendRpcResult =
  | { status: 'not-materialized' }
  | { status: 'week-number-conflict'; last_week_number: number }
  | { status: 'appended'; weeks_created: number; matches_created: number };

/** Adds `weeks` to a season that already has real weeks, via `append_season_weeks()`. The weeks must
 * pass `validateDraftIntegrity()` against the season's current roster, and the DB function refuses
 * week numbers at or before the season's last. */
export async function appendSeasonWeeks(supabaseAdmin: SupabaseClient, seasonId: number, weeks: DraftScheduleWeek[]): Promise<AppendResult> {
  const roster = await getSeasonRoster(seasonId);
  const integrity = validateDraftIntegrity(weeks, roster.map((r) => r.player_id));
  if (!integrity.ok) return { status: 'invalid', issues: integrity.issues };

  const { data, error } = await supabaseAdmin.rpc('append_season_weeks', { p_season_id: seasonId, p_weeks: toDraftWeeksPayload(weeks) });
  if (error) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'schedule_append', `Schedule append failed: ${error.message}`);
    throw error;
  }

  const result = data as AppendRpcResult;
  if (result.status === 'not-materialized') return { status: 'not-materialized' };
  if (result.status === 'week-number-conflict') return { status: 'week-number-conflict', lastWeekNumber: result.last_week_number };

  await clearOpsError(supabaseAdmin, 'season', seasonId, 'schedule_append');
  return { status: 'appended', weeksCreated: result.weeks_created, matchesCreated: result.matches_created };
}
