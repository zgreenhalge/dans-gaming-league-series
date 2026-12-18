/**
 * Persists a generated schedule (`buildRosterSchedule()`'s output) into the editable draft tables
 * (`season_schedule_draft_weeks`/`season_schedule_draft_matches`) — the DB-touching counterpart to
 * `season-schedule.ts` / `season-schedule-engine.ts`'s pure planning, mirroring the
 * `gauntlet-bracket.ts` (pure) / `gauntlet-engine.ts` (persists) split.
 *
 * generateSeasonScheduleDraft()/saveSeasonScheduleDraft()/deleteSeasonScheduleDraft()/
 * confirmSeasonScheduleDraft()/rollbackSeasonScheduleDraft() each call one Postgres function
 * (`generate_season_schedule_draft()` etc., `supabase/migrations/`) that does the whole
 * delete/insert-or-update sequence in one DB transaction — a mid-operation failure rolls back
 * cleanly with no partial state, with no JS-side compensating cleanup needed. Each function also
 * takes a real Postgres row lock on the season (`select ... for update`, via the shared
 * `lock_and_check_season_materialized()` SQL helper) as its first statement, serializing concurrent
 * generate/save/delete/confirm/rollback calls for the same season at the database level, and runs
 * its own "is this season already materialized?" check after acquiring that lock — so two
 * concurrent calls (e.g. a generate and a confirm) can't interleave; whichever acquires the lock
 * first fully commits, including its own check, before the other's lock wait releases.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { buildRosterSchedule } from './season-schedule-engine';
import type { DoubleheaderPolicy } from './season-schedule';
import { stageLengths, type SeasonFormatSettings } from './season-format';
import { getSeason, getSeasonScheduleDraft, getSeasonRoster, getLedgerSeed, toDraftScheduleWeeks } from './queries';
import {
  validateDraftIntegrity,
  validateDraftCompleteness,
  strongestMetRequirement,
  type CompletenessRequirement,
  type DraftScheduleWeek,
  type ValidationIssue,
} from './season-schedule-validation';
import { recordOpsError, clearOpsError } from './ops-errors';

/** Thrown by generateSeasonScheduleDraft()/saveSeasonScheduleDraft()/deleteSeasonScheduleDraft()
 * once a season's schedule has been confirmed (real `weeks` exist) — the draft is superseded at
 * that point and editing it further would give no indication that it's now completely decoupled
 * from what's actually been materialized. `confirmSeasonScheduleDraft()` itself doesn't use this:
 * it already reports the equivalent case as its own typed `{ status: 'already-materialized' }`
 * result rather than throwing, since a repeat confirm attempt is an expected, non-exceptional
 * outcome for its caller to branch on. */
export class ScheduleAlreadyMaterializedError extends Error {
  constructor(seasonId: number) {
    super(`Season ${seasonId}'s schedule has already been confirmed — its draft can no longer be edited`);
    this.name = 'ScheduleAlreadyMaterializedError';
  }
}

/** A cheap, non-transactional read used only to order confirmSeasonScheduleDraft()'s "already
 * materialized" outcome ahead of its "no draft exists" one when both could apply (see its own
 * comment) — never relied on as the actual guard against a race, since every write path's own RPC
 * re-checks this atomically under its row lock regardless. */
async function hasMaterializedSchedule(supabaseAdmin: SupabaseClient, seasonId: number): Promise<boolean> {
  const { data, error } = await supabaseAdmin.from('weeks').select('id').eq('season_id', seasonId).limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Maps ScheduleAlreadyMaterializedError (the season's schedule was already confirmed) to 409, and
 * everything else to 500 — shared by every route in this file's area. */
export function mapScheduleDraftError(err: unknown): { error: string; status: number } {
  if (err instanceof ScheduleAlreadyMaterializedError) {
    return { error: err.message, status: 409 };
  }
  return { error: (err as Error).message, status: 500 };
}

type WriteRpcResult = { status: 'ok' } | { status: 'already-materialized' };

/** Throws `ScheduleAlreadyMaterializedError` if `result` reports the season already materialized —
 * the shared branch behind generateSeasonScheduleDraft()/saveSeasonScheduleDraft()/
 * deleteSeasonScheduleDraft(), which otherwise all repeat the same `if (status === …) throw …`. */
function assertNotMaterialized(result: WriteRpcResult, seasonId: number): void {
  if (result.status === 'already-materialized') {
    throw new ScheduleAlreadyMaterializedError(seasonId);
  }
}

export function toDraftWeeksPayload(weeks: DraftScheduleWeek[]) {
  return weeks.map((w) => ({
    week_number: w.week_number,
    bye_player_ids: w.bye_player_ids,
    matches: w.matches.map((m) => ({
      match_number: m.match_number,
      pod_number: m.pod_number ?? null,
      division: m.division ?? null,
      shirts_player1_id: m.shirts[0],
      shirts_player2_id: m.shirts[1],
      skins_player1_id: m.skins[0],
      skins_player2_id: m.skins[1],
    })),
  }));
}

/** Replaces a season's entire draft schedule with a freshly generated one, via the
 * `generate_season_schedule_draft()` DB function (delete the existing draft, insert the new plan
 * week by week, one transaction). Always a full regenerate — a season with locked-in results needs
 * the more careful "regenerate only the still-unplayed weeks" operation, which doesn't exist yet
 * (it depends on confirm/materialize existing first) and must not be reached for such a season in
 * the meantime. Refuses with `ScheduleAlreadyMaterializedError` once the season's schedule has been
 * confirmed — `season.status === 'UPCOMING'` alone doesn't rule this out, since confirming
 * deliberately doesn't change status (that's a separate admin action).
 *
 * `options.requirement` is stored on the season with the draft (`seasons.schedule_requirement`) and is
 * what confirming later checks coverage against; omitted, the stored one stands. The generator always
 * builds the round robin, which meets every requirement.
 *
 * Seeds the generator's shirts/skins optimizer with each roster player's real career balance
 * (`getSideBalance()`) rather than starting every player at zero — a player already skewed from
 * past seasons trends back toward even instead of this new season treating their history as if it
 * never happened. Likewise `getShortCountHistory()` steers the short match count (roster size mod 4
 * = 2) toward players who haven't had it in past seasons. */
export async function generateSeasonScheduleDraft(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  playerIds: number[],
  options?: { doubleheaderPolicy?: DoubleheaderPolicy; requirement?: CompletenessRequirement },
): Promise<void> {
  const seed = await getLedgerSeed(playerIds);
  const plan = buildRosterSchedule(playerIds, { doubleheaderPolicy: options?.doubleheaderPolicy, seed });

  await writeDraft(
    supabaseAdmin,
    seasonId,
    plan.map((week) => ({
      week_number: week.week,
      bye_player_ids: week.byePlayerIds,
      matches: week.matches.map((m, i) => ({ match_number: i + 1, shirts: m.shirts, skins: m.skins })),
    })),
    options?.requirement,
  );
}

/** Stores the format settings a season's draft was planned with (`seasons.format_settings`) and the
 * week count of the one stage the draft holds (`seasons.format_stage_weeks`), or clears both with
 * null. They describe the draft's plan, so every write that replaces or removes the draft sets or
 * clears them with it. */
async function writeFormatSettings(supabaseAdmin: SupabaseClient, seasonId: number, plan: { settings: SeasonFormatSettings; stageWeeks: number } | null): Promise<void> {
  const { error } = await supabaseAdmin
    .from('seasons')
    .update({ format_settings: plan?.settings ?? null, format_stage_weeks: plan ? [plan.stageWeeks] : null })
    .eq('id', seasonId);
  if (error) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'schedule_generate', `Storing the season's format settings failed: ${error.message}`);
    throw error;
  }
}

/** Replaces a season's draft with `weeks` through the `generate_season_schedule_draft()` DB function,
 * recording or clearing the `schedule_generate` ops error around it, then stores `formatSettings`
 * (the settings the weeks were planned with, null for weeks planned any other way). */
async function writeDraft(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  weeks: DraftScheduleWeek[],
  requirement: CompletenessRequirement | undefined,
  formatSettings: SeasonFormatSettings | null = null,
): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('generate_season_schedule_draft', {
    p_season_id: seasonId,
    p_weeks: toDraftWeeksPayload(weeks),
    p_requirement: requirement,
  });
  if (error) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'schedule_generate', `Schedule generate failed: ${error.message}`);
    throw error;
  }
  assertNotMaterialized(data as WriteRpcResult, seasonId);
  await writeFormatSettings(supabaseAdmin, seasonId, formatSettings && { settings: formatSettings, stageWeeks: weeks.length });
  await clearOpsError(supabaseAdmin, 'season', seasonId, 'schedule_generate');
}

/** Replaces a season's draft with weeks built elsewhere — a Schedule Lab plan through
 * `planToDraftWeeks()` — instead of the round robin `generateSeasonScheduleDraft()` builds. The weeks
 * must pass `validateDraftIntegrity()` against `rosterIds` (the season's roster) and play exactly that roster (a
 * plan for other players would leave someone out of the season), else nothing is written. `formatSettings`, when the weeks come from `buildFormatPlan()`, are stored with them (`seasons.format_settings`) so the season's later stages are planned from them. The weeks are then the plan's first
 * stage, and its week count is the season's one planned stage (`seasons.format_stage_weeks`). The stored
 * requirement is `requirement`, or the strictest one the weeks meet (`strongestMetRequirement()`).
 * Refuses with `ScheduleAlreadyMaterializedError` once the schedule has been confirmed. */
export async function createSeasonScheduleDraftFromWeeks(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  weeks: DraftScheduleWeek[],
  rosterIds: number[],
  requirement?: CompletenessRequirement,
  formatSettings: SeasonFormatSettings | null = null,
): Promise<SaveDraftResult> {
  const issues = validateDraftIntegrity(weeks, rosterIds).issues;
  const firstStage = formatSettings && stageLengths(formatSettings)[0];
  if (firstStage && weeks.length !== firstStage) {
    issues.push({ message: `The draft holds the plan's first stage, ${firstStage} weeks; these are ${weeks.length}` });
  }
  const playing = new Set(weeks.flatMap((w) => w.matches.flatMap((m) => [...m.shirts, ...m.skins])));
  for (const id of rosterIds) {
    if (!playing.has(id)) issues.push({ message: `Player ${id} is on the season's roster but plays in none of the weeks` });
  }
  if (issues.length > 0) return { ok: false, issues };

  await writeDraft(supabaseAdmin, seasonId, weeks, requirement ?? strongestMetRequirement(weeks, rosterIds), formatSettings);
  return { ok: true };
}

/** Deletes a season's entire draft schedule via the `delete_season_schedule_draft()` DB function.
 * Refuses with `ScheduleAlreadyMaterializedError` once the season's schedule has been confirmed —
 * clearing the draft at that point wouldn't touch the real materialized `weeks`/`matches`, but it
 * would destroy the one record of what was actually confirmed, with nothing to show it's now gone. */
export async function deleteSeasonScheduleDraft(supabaseAdmin: SupabaseClient, seasonId: number): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc('delete_season_schedule_draft', { p_season_id: seasonId });
  if (error) throw error;
  assertNotMaterialized(data as WriteRpcResult, seasonId);
  await writeFormatSettings(supabaseAdmin, seasonId, null);
}

export type SaveDraftResult = { ok: true } | { ok: false; issues: ValidationIssue[] };

/** Applies a hand-edit to an existing draft via the `save_season_schedule_draft()` DB function —
 * reassigns which players occupy which slots, keyed by `(week_number, match_number)`. Unlike
 * `generateSeasonScheduleDraft()`, this never inserts or deletes rows: the editor only ever
 * reassigns players within the week/match structure generation already created, so every
 * `(week_number, match_number)` in `weeks` is expected to already have a matching draft row —
 * regenerating (which does add/remove rows) is a separate operation; the DB function raises if one
 * is missing. Refuses (without writing anything) if the proposed draft fails
 * `validateDraftIntegrity()` against the season's current DB roster (not whatever roster the
 * client last had) — never trusting client-side validation alone. Also refuses with
 * `ScheduleAlreadyMaterializedError` once the season's schedule has been confirmed — hand-editing a
 * superseded draft would give no indication it's now decoupled from the real schedule. A `requirement`
 * is stored with the edit; omitted, the stored one stands. */
export async function saveSeasonScheduleDraft(
  supabaseAdmin: SupabaseClient,
  seasonId: number,
  weeks: DraftScheduleWeek[],
  requirement?: CompletenessRequirement,
): Promise<SaveDraftResult> {
  const roster = await getSeasonRoster(seasonId);

  const integrity = validateDraftIntegrity(weeks, roster.map((r) => r.player_id));
  if (!integrity.ok) {
    return { ok: false, issues: integrity.issues };
  }

  const { data, error } = await supabaseAdmin.rpc('save_season_schedule_draft', {
    p_season_id: seasonId,
    p_weeks: toDraftWeeksPayload(weeks),
    p_requirement: requirement,
  });
  if (error) throw error;
  assertNotMaterialized(data as WriteRpcResult, seasonId);

  return { ok: true };
}

export type ConfirmResult =
  | { status: 'already-materialized' }
  | { status: 'no-draft' }
  | {
      status: 'invalid';
      integrityIssues: ValidationIssue[];
      missingTeammatePairs: [number, number][];
      missingOpponentPairs: [number, number][];
      neverMetPairs: [number, number][];
    }
  | { status: 'confirmed'; weeksCreated: number; matchesCreated: number };

type ConfirmRpcResult =
  | { status: 'already-materialized' }
  | { status: 'confirmed'; weeks_created: number; matches_created: number };

/** Materializes a season's draft into real `weeks`/`matches`/`player_match_stats` rows, via the
 * `confirm_season_schedule_draft()` DB function — `player_match_stats` gets zero-value placeholder
 * rows per participant, same as `materializePod()` does for a gauntlet match before it's played.
 * Refuses if the season already has any real `weeks` (no double-materialize) or if the draft fails
 * either check — both `validateDraftIntegrity()` and `validateDraftCompleteness()` (against the
 * season's stored `schedule_requirement`) must pass, not
 * just integrity; confirming is the one place completeness stops being advisory. The draft rows
 * themselves are left untouched either way, so a rejected confirm can just be re-attempted after
 * more edits.
 *
 * The DB function materializes the exact `draftWeeks` snapshot validated below (passed as its
 * `p_weeks` argument), rather than re-reading `season_schedule_draft_weeks`/`_matches` itself —
 * otherwise a concurrent `saveSeasonScheduleDraft()` landing between this function's validation and
 * its RPC call could change what's persisted in those tables without changing what was actually
 * validated, and the RPC would materialize that unvalidated edit. Passing the validated snapshot
 * guarantees whatever gets materialized always passed validation here. It does NOT guarantee the
 * newest edit wins: a concurrent save committing in that same window is simply never reflected in
 * this confirm (the row lock only serializes the two DB functions' own SQL against each other, not
 * this function's JS-side read/validate step, which runs before either is called) — accepted rather
 * than closed with an optimistic-concurrency check, since it can only ever discard a valid,
 * already-persisted edit, never corrupt data or double-materialize.
 *
 * The `hasMaterializedSchedule()` read below is a non-transactional pre-check, not the actual
 * guard (the DB function re-checks atomically under its own row lock) — it exists only so
 * "already confirmed" reports ahead of "no draft exists yet" when a season somehow has neither a
 * draft nor this check (this can't happen through normal use, since confirm never touches draft
 * rows and delete refuses once materialized, but the ordering is worth preserving over silently
 * reporting the wrong reason). */
export async function confirmSeasonScheduleDraft(supabaseAdmin: SupabaseClient, seasonId: number): Promise<ConfirmResult> {
  if (await hasMaterializedSchedule(supabaseAdmin, seasonId)) {
    return { status: 'already-materialized' };
  }

  const [draftWithPlayers, roster, season] = await Promise.all([
    getSeasonScheduleDraft(seasonId),
    getSeasonRoster(seasonId),
    getSeason(seasonId),
  ]);

  // Without this, an empty draft against a 0-1 player roster would pass both checks vacuously
  // (nothing to violate, no pairs to require) and "confirm" a schedule with 0 weeks/matches.
  if (draftWithPlayers.length === 0) {
    return { status: 'no-draft' };
  }

  const draftWeeks = toDraftScheduleWeeks(draftWithPlayers);
  const rosterPlayerIds = roster.map((r) => r.player_id);

  const integrity = validateDraftIntegrity(draftWeeks, rosterPlayerIds);
  const completeness = validateDraftCompleteness(draftWeeks, rosterPlayerIds, season?.schedule_requirement);

  if (!integrity.ok || !completeness.complete) {
    return {
      status: 'invalid',
      integrityIssues: integrity.issues,
      missingTeammatePairs: completeness.missingTeammatePairs,
      missingOpponentPairs: completeness.missingOpponentPairs,
      neverMetPairs: completeness.neverMetPairs,
    };
  }

  const { data, error } = await supabaseAdmin.rpc('confirm_season_schedule_draft', {
    p_season_id: seasonId,
    p_weeks: toDraftWeeksPayload(draftWeeks),
  });
  if (error) {
    await recordOpsError(supabaseAdmin, 'season', seasonId, 'schedule_confirm', `Schedule confirm failed: ${error.message}`);
    throw error;
  }

  const result = data as ConfirmRpcResult;
  if (result.status === 'already-materialized') return { status: 'already-materialized' };

  await clearOpsError(supabaseAdmin, 'season', seasonId, 'schedule_confirm');
  return { status: 'confirmed', weeksCreated: result.weeks_created, matchesCreated: result.matches_created };
}

export type RollbackResult =
  | { status: 'not-materialized' }
  | { status: 'rolled-back'; weeksDeleted: number; protectedWeekNumbers: number[] };

type RollbackRpcResult =
  | { status: 'not-materialized' }
  | { status: 'rolled-back'; weeks_deleted: number; protected_week_numbers: number[] };

/** Un-confirms a season's real schedule via the `rollback_season_schedule_draft()` DB function:
 * deletes `weeks` (cascading `matches`/`player_match_stats`, all `on delete cascade`) restricted to
 * weeks with no played match yet — a played match is never deleted, so a week with even one is left
 * alone entirely and reported back in `protectedWeekNumbers`. The draft this season was originally
 * confirmed from is never touched, so once every remaining real week is either rolled back or
 * played, the season is back to (or ends up permanently short of) a re-editable draft state the
 * normal generate/save/delete/confirm flow can pick back up. A season with no real schedule at all
 * reports `not-materialized` rather than a no-op `rolled-back` with nothing deleted, so a caller can
 * tell "there was nothing to roll back" apart from "there was, and none of it qualified". */
export async function rollbackSeasonScheduleDraft(supabaseAdmin: SupabaseClient, seasonId: number): Promise<RollbackResult> {
  const { data, error } = await supabaseAdmin.rpc('rollback_season_schedule_draft', { p_season_id: seasonId });
  if (error) throw error;

  const result = data as RollbackRpcResult;
  if (result.status === 'not-materialized') return { status: 'not-materialized' };
  return { status: 'rolled-back', weeksDeleted: result.weeks_deleted, protectedWeekNumbers: result.protected_week_numbers };
}
