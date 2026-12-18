/**
 * Plans and stores the next stage of a regular season that is already under way. The season's real
 * weeks are the stages played so far (`playedStagesFromSchedule()`), `buildFormatPlan()` drafts and
 * plans the stage after them from the real records, and `appendSeasonWeeks()` adds those weeks to
 * the season with the `append_season_weeks()` DB function. Planning is separate from storing so a
 * caller can show the plan before committing it.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { buildFormatPlan, stageCount, stageLengths, type FormatPlan, type SeasonFormatSettings } from './season-format';
import { planToDraftWeeks } from './season-plan-draft';
import { playedStagesFromSchedule } from './season-stages';
import { toDraftWeeksPayload } from './season-schedule-draft-engine';
import { validateDraftIntegrity, type DraftScheduleWeek, type ValidationIssue } from './season-schedule-validation';
import { getLedgerSeed, getPlayersById, getRatedPlayers, getSeasonRoster, getSeasonSchedule } from './queries';
import { recordOpsError, clearOpsError } from './ops-errors';

export type NextStagePlan =
  | { ok: false; issues: string[] }
  | {
      ok: true;
      plan: FormatPlan;
      /** The weeks after the played stages, as the draft shape `appendSeasonWeeks()` stores. */
      weeks: DraftScheduleWeek[];
    };

/** The plan for the stage after the first `playedStages` stages of `seasonId`, from its real weeks.
 * `settings` are the ones the season was planned with; the played stages' week counts come from
 * them and must add up to the weeks the season already has. */
export async function planNextStage(seasonId: number, settings: SeasonFormatSettings, playedStages: number): Promise<NextStagePlan> {
  if (!Number.isInteger(playedStages) || playedStages < 1 || playedStages >= stageCount(settings)) {
    return { ok: false, issues: [`Played stages must be from 1 to ${stageCount(settings) - 1}.`] };
  }
  const stageWeekCounts = stageLengths(settings).slice(0, playedStages);
  const playedWeeks = stageWeekCounts.reduce((sum, count) => sum + count, 0);

  const [schedule, roster, allPlayers] = await Promise.all([getSeasonSchedule(seasonId), getSeasonRoster(seasonId), getPlayersById()]);
  if (schedule.length !== playedWeeks) {
    return { ok: false, issues: [`The season has ${schedule.length} weeks, but the first ${playedStages} stages of these settings hold ${playedWeeks}.`] };
  }

  const rosterIds = roster.map((r) => r.player_id);
  const [players, seed] = await Promise.all([
    getRatedPlayers(new Map(rosterIds.flatMap((id) => (allPlayers.has(id) ? [[id, allPlayers.get(id)!] as const] : [])))),
    getLedgerSeed(rosterIds),
  ]);

  const played = playedStagesFromSchedule(schedule, stageWeekCounts);
  const result = buildFormatPlan(players, settings, { played, seed: { sideBalance: seed.sideBalance } });
  if (!result.ok) return result;

  const weeks = planToDraftWeeks(result.plan).filter((w) => w.week_number > playedWeeks);
  return { ok: true, plan: result.plan, weeks };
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
