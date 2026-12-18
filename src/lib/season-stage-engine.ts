/**
 * Plans and stores the next stage of a regular season that is already under way. The season's real
 * weeks are the stages played so far (`playedStagesFromSchedule()`), `buildFormatPlan()` drafts and
 * plans the stage after them from the real records, and `appendSeasonWeeks()` adds those weeks to
 * the season with the `append_season_weeks()` DB function. Planning is separate from storing so a
 * caller can show the plan before committing it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { buildFormatPlan, stageLengths, totalWeeks, type SeasonFormatSettings } from './season-format';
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

/** The plan for the stage after the ones `seasonId` has planned, from its real weeks. `settings` are
 * the season's current ones (`seasons.format_settings`) and `plannedWeeks` the week counts of the
 * stages planned so far (`seasons.format_stage_weeks`): those weeks must be the season's, numbered 1
 * to their total, with every match scored, and the settings split the weeks they leave over the
 * stages after them. */
export async function planNextStage(seasonId: number, settings: SeasonFormatSettings, plannedWeeks: number[]): Promise<NextStagePlan> {
  const [schedule, roster, allPlayers] = await Promise.all([getSeasonSchedule(seasonId), getSeasonRoster(seasonId), getPlayersById()]);

  const playedStages = plannedWeeks.length;
  const playedWeeks = totalWeeks(plannedWeeks);
  if (schedule.length !== playedWeeks) {
    return { ok: false, issues: [`The season has ${schedule.length} weeks, but its ${playedStages} planned stage(s) hold ${playedWeeks}.`] };
  }
  const lengths = stageLengths(settings, plannedWeeks);
  if (playedStages >= lengths.length) {
    return { ok: false, issues: ['Every stage of the season is already planned.'] };
  }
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
    played = playedStagesFromSchedule(schedule, plannedWeeks);
  } catch (err) {
    if (err instanceof PlayedStagesError) return { ok: false, issues: [err.message] };
    throw err;
  }
  const result = buildFormatPlan(players, settings, { played, seed: { sideBalance } });
  if (!result.ok) return result;

  // Only the next stage is stored: each later stage is drafted from the results of the one before.
  const nextStageEnd = playedWeeks + lengths[playedStages];
  const weeks = planToDraftWeeks(result.plan).filter((w) => w.week_number > playedWeeks && w.week_number <= nextStageEnd);
  return { ok: true, weeks };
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

export type SaveFormatResult =
  | { status: 'saved' }
  | { status: 'no-settings' }
  | { status: 'stage-conflict'; plannedStageWeeks: number[] };

type SaveFormatRpcResult =
  | { status: 'ok' }
  | { status: 'no-settings' }
  | { status: 'stage-conflict'; planned_stage_weeks: number[] };

/** Replaces the format settings stored for a season (`seasons.format_settings`) with `settings`, via
 * `set_season_format_settings()`. The stages already planned (`seasons.format_stage_weeks`) are
 * untouched, and the DB function checks them again under the season's lock: settings that leave a
 * later stage no week come back as `stage-conflict` with the stages now planned, as does a stage
 * appended since the caller checked `settings` (`formatEditIssues()`). */
export async function saveFormatSettings(supabaseAdmin: SupabaseClient, seasonId: number, settings: SeasonFormatSettings): Promise<SaveFormatResult> {
  const { data, error } = await supabaseAdmin.rpc('set_season_format_settings', { p_season_id: seasonId, p_settings: settings });
  if (error) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'schedule_append', `Saving the season's format settings failed: ${error.message}`);
    throw error;
  }
  await clearOpsError(supabaseAdmin, 'season', seasonId, 'schedule_append');

  const result = data as SaveFormatRpcResult;
  if (result.status === 'no-settings') return result;
  if (result.status === 'stage-conflict') return { status: 'stage-conflict', plannedStageWeeks: result.planned_stage_weeks };
  return { status: 'saved' };
}
