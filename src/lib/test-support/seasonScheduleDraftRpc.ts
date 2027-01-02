/**
 * Test-local fakes for the five `*_season_schedule_draft` Postgres RPCs
 * (`supabase/migrations/20260820160000_atomic_season_schedule_draft_rpcs.sql`) — see
 * fakeSupabase.ts's own header comment on why `.rpc()` has no generic in-memory equivalent and
 * needs a per-name fake registered by the test that exercises it. Shared by every test that drives
 * `season-schedule-draft-engine.ts` far enough to reach one of these RPC calls.
 *
 * The real functions run inside one Postgres transaction and rely on `on delete cascade` (`weeks`
 * -> `matches` -> `player_match_stats`) for rollback's deletes — this fake has no transactions to
 * roll back (every mutation here is already atomic JS, no partial-failure path exists to simulate)
 * and no FK cascade, so `confirm`'s inserts and `rollback`'s deletes are done by hand in the same
 * shape the real cascade would produce.
 */

import { findPhase } from './seasonRows';
import { nextId, type FakeDb, type Row, type RpcHandler } from './fakeSupabase';
import { isPlayedScore } from '../util';

type RpcWeek = {
  week_number: number;
  bye_player_ids: number[];
  matches: {
    match_number: number;
    pod_number?: number | null;
    division?: number | null;
    shirts_player1_id: number;
    shirts_player2_id: number;
    skins_player1_id: number;
    skins_player2_id: number;
  }[];
};

const ZERO_MATCH_STATS = {
  kills: 0,
  assists: 0,
  deaths: 0,
  damage: 0,
  adr: 0,
  rounds_played: 0,
  rounds_won: 0,
  is_win: false,
};

export function isMaterialized(db: FakeDb, seasonId: number): boolean {
  return (db.weeks ?? []).some((w) => w.season_id === seasonId && w.phase === 'regular');
}

export function draftWeeksOf(db: FakeDb, seasonId: number): Row[] {
  return (db.season_schedule_draft_weeks ?? []).filter((w) => w.season_id === seasonId);
}

function draftMatchesOf(db: FakeDb, draftWeekId: unknown): Row[] {
  return (db.season_schedule_draft_matches ?? []).filter((m) => m.draft_week_id === draftWeekId);
}

/** Deletes a season's draft (byes and matches, then weeks) — the shared body behind the `generate` and
 * `delete` fakes below, mirroring the real functions' own shared delete sequence. */
export function deleteDraft(db: FakeDb, seasonId: number): void {
  const weekIds = draftWeeksOf(db, seasonId).map((w) => w.id);
  db.season_schedule_draft_byes = (db.season_schedule_draft_byes ?? []).filter((b) => !weekIds.includes(b.draft_week_id));
  db.season_schedule_draft_matches = (db.season_schedule_draft_matches ?? []).filter((m) => !weekIds.includes(m.draft_week_id));
  db.season_schedule_draft_weeks = (db.season_schedule_draft_weeks ?? []).filter((w) => w.season_id !== seasonId);
}

function insertDraft(db: FakeDb, seasonId: number, weeks: RpcWeek[]): void {
  db.season_schedule_draft_weeks ??= [];
  db.season_schedule_draft_byes ??= [];
  db.season_schedule_draft_matches ??= [];
  for (const week of weeks) {
    const weekId = nextId(db.season_schedule_draft_weeks);
    db.season_schedule_draft_weeks.push({
      id: weekId,
      season_id: seasonId,
      week_number: week.week_number,
    });
    for (const playerId of week.bye_player_ids) db.season_schedule_draft_byes.push({ draft_week_id: weekId, player_id: playerId });
    for (const match of week.matches) {
      db.season_schedule_draft_matches.push({
        id: nextId(db.season_schedule_draft_matches),
        draft_week_id: weekId,
        match_number: match.match_number,
        pod_number: match.pod_number ?? null,
        division: match.division ?? null,
        shirts_player1_id: match.shirts_player1_id,
        shirts_player2_id: match.shirts_player2_id,
        skins_player1_id: match.skins_player1_id,
        skins_player2_id: match.skins_player2_id,
      });
    }
  }
}

/** Mirrors the real functions' `p_requirement`: stored on the season row when given, left alone when null. */
function storeRequirement(db: FakeDb, seasonId: number, requirement: unknown): void {
  if (requirement == null) return;
  const season = (db.seasons ?? []).find((s) => s.id === seasonId);
  if (season) season.schedule_requirement = requirement;
}

/** Mirrors the real functions' format columns: generate stores the settings and the draft's weeks as
 * the one planned stage, and null settings clear both. */
function storeFormat(db: FakeDb, seasonId: number, settings: unknown, weekCount: number): void {
  const season = findPhase(db, seasonId, 'regular');
  if (!season) return;
  season.format_settings = settings ?? null;
  season.format_stage_weeks = settings == null ? null : [weekCount];
}

/** A delete clears the season's format with the draft. */
function clearFormat(db: FakeDb, seasonId: number): void {
  storeFormat(db, seasonId, null, 0);
}

function makeGenerate(): RpcHandler {
  return (args, db) => {
    const seasonId = args.p_season_id as number;
    if (isMaterialized(db, seasonId)) return { status: 'already-materialized' };
    storeRequirement(db, seasonId, args.p_requirement);
    storeFormat(db, seasonId, args.p_format_settings, (args.p_weeks as RpcWeek[]).length);
    deleteDraft(db, seasonId);
    insertDraft(db, seasonId, args.p_weeks as RpcWeek[]);
    return { status: 'ok' };
  };
}

function makeDelete(): RpcHandler {
  return (args, db) => {
    const seasonId = args.p_season_id as number;
    if (isMaterialized(db, seasonId)) return { status: 'already-materialized' };
    clearFormat(db, seasonId);
    deleteDraft(db, seasonId);
    return { status: 'ok' };
  };
}

function makeSave(): RpcHandler {
  return (args, db) => {
    const seasonId = args.p_season_id as number;
    if (isMaterialized(db, seasonId)) return { status: 'already-materialized' };
    storeRequirement(db, seasonId, args.p_requirement);

    for (const week of args.p_weeks as RpcWeek[]) {
      const weekRow = draftWeeksOf(db, seasonId).find((w) => w.week_number === week.week_number);
      if (!weekRow) {
        throw new Error(`save_season_schedule_draft: no draft week ${week.week_number} exists for season ${seasonId}`);
      }
      db.season_schedule_draft_byes = (db.season_schedule_draft_byes ?? []).filter((b) => b.draft_week_id !== weekRow.id);
      for (const playerId of week.bye_player_ids) db.season_schedule_draft_byes.push({ draft_week_id: weekRow.id, player_id: playerId });

      for (const match of week.matches) {
        const matchRow = draftMatchesOf(db, weekRow.id).find((m) => m.match_number === match.match_number);
        if (!matchRow) {
          throw new Error(
            `save_season_schedule_draft: no draft match ${match.match_number} in week ${week.week_number} exists for season ${seasonId}`,
          );
        }
        matchRow.pod_number = match.pod_number ?? null;
        matchRow.division = match.division ?? null;
        matchRow.shirts_player1_id = match.shirts_player1_id;
        matchRow.shirts_player2_id = match.shirts_player2_id;
        matchRow.skins_player1_id = match.skins_player1_id;
        matchRow.skins_player2_id = match.skins_player2_id;
      }
    }
    return { status: 'ok' };
  };
}

/** Materializes the exact `p_weeks` payload passed in, mirroring the real function — it never reads
 * `season_schedule_draft_weeks`/`_matches` itself (see the real function's own comment on why:
 * confirmSeasonScheduleDraft() validates a snapshot and must materialize that same snapshot, not
 * whatever the draft tables happen to hold when this call lands). */
function makeConfirm(): RpcHandler {
  return (args, db) => {
    const seasonId = args.p_season_id as number;
    if (isMaterialized(db, seasonId)) return { status: 'already-materialized' };

    db.weeks ??= [];
    db.matches ??= [];
    db.player_match_stats ??= [];
    let weeksCreated = 0;
    let matchesCreated = 0;

    for (const week of args.p_weeks as RpcWeek[]) {
      const weekId = nextId(db.weeks);
      db.weeks.push({ id: weekId, season_id: seasonId, phase: 'regular', week_number: week.week_number });
      weeksCreated++;
      db.week_byes ??= [];
      for (const playerId of week.bye_player_ids) db.week_byes.push({ week_id: weekId, player_id: playerId });

      for (const match of week.matches) {
        const matchId = nextId(db.matches);
        db.matches.push({
          id: matchId,
          week_id: weekId,
          match_number: match.match_number,
          pod_number: match.pod_number ?? null,
          division: match.division ?? null,
          is_playoff_game: false,
          final_score: null,
          skins_pick: null,
          shirts_ban: null,
          shirts_ban2: null,
          skins_ban1: null,
          skins_ban2: null,
          shirts_pick: null,
          skins_starting_side: null,
        });
        matchesCreated++;

        db.player_match_stats.push(
          { id: nextId(db.player_match_stats), match_id: matchId, player_id: match.shirts_player1_id, faction: 'SHIRTS', ...ZERO_MATCH_STATS },
          { id: nextId(db.player_match_stats), match_id: matchId, player_id: match.shirts_player2_id, faction: 'SHIRTS', ...ZERO_MATCH_STATS },
          { id: nextId(db.player_match_stats), match_id: matchId, player_id: match.skins_player1_id, faction: 'SKINS', ...ZERO_MATCH_STATS },
          { id: nextId(db.player_match_stats), match_id: matchId, player_id: match.skins_player2_id, faction: 'SKINS', ...ZERO_MATCH_STATS },
        );
      }
    }

    // The `matches_advance_phase` trigger's effect.
    const regular = findPhase(db, seasonId, 'regular');
    if (regular) regular.status = 'LOCKED';

    return { status: 'confirmed', weeks_created: weeksCreated, matches_created: matchesCreated };
  };
}

function makeRollback(): RpcHandler {
  return (args, db) => {
    const seasonId = args.p_season_id as number;
    const seasonWeeks = (db.weeks ?? []).filter((w) => w.season_id === seasonId && w.phase === 'regular');
    if (seasonWeeks.length === 0) return { status: 'not-materialized' };

    const isWeekPlayed = (weekId: unknown) =>
      (db.matches ?? []).some((m) => m.week_id === weekId && isPlayedScore(m.final_score as string | null));

    const deletableWeekIds = seasonWeeks.filter((w) => !isWeekPlayed(w.id)).map((w) => w.id);
    const protectedWeekNumbers = seasonWeeks
      .filter((w) => !deletableWeekIds.includes(w.id))
      .map((w) => w.week_number as number)
      .sort((a, b) => a - b);

    const deletableMatchIds = (db.matches ?? []).filter((m) => deletableWeekIds.includes(m.week_id)).map((m) => m.id);
    db.player_match_stats = (db.player_match_stats ?? []).filter((s) => !deletableMatchIds.includes(s.match_id));
    db.matches = (db.matches ?? []).filter((m) => !deletableMatchIds.includes(m.id));
    db.week_byes = (db.week_byes ?? []).filter((b) => !deletableWeekIds.includes(b.week_id));
    db.weeks = (db.weeks ?? []).filter((w) => !deletableWeekIds.includes(w.id));

    // A stage stays planned while all its weeks survive, from week 1 with no gap; with none whole,
    // the first stage (the draft's) stays.
    const season = findPhase(db, seasonId, 'regular');
    const planned = season?.format_stage_weeks as number[] | null | undefined;
    if (season && planned) {
      const remaining = new Set(db.weeks.filter((w) => w.season_id === seasonId && w.phase === 'regular').map((w) => w.week_number as number));
      let intact = 0;
      while (remaining.has(intact + 1)) intact++;
      const kept: number[] = [];
      let throughWeek = 0;
      for (const weeks of planned) {
        throughWeek += weeks;
        if (throughWeek > intact) break;
        kept.push(weeks);
      }
      season.format_stage_weeks = kept.length > 0 ? kept : planned.slice(0, 1);
    }

    return { status: 'rolled-back', weeks_deleted: deletableWeekIds.length, protected_week_numbers: protectedWeekNumbers };
  };
}

/** `set_season_format_settings()`: stores the settings unless the planned stages differ from the ones
 * the caller expected. */
function makeSetFormatSettings(): RpcHandler {
  return (args, db) => {
    const season = findPhase(db, args.p_season_id as number, 'regular');
    if (!season) throw new Error(`set_season_format_settings: no season ${args.p_season_id}`);
    const planned = season.format_stage_weeks as number[] | null;
    if (!planned) throw new Error(`set_season_format_settings: season ${args.p_season_id} has no stored format`);
    if (planned.join() !== (args.p_expected_planned as number[]).join()) return { status: 'stage-conflict', planned_stage_weeks: planned };
    season.format_settings = args.p_settings;
    return { status: 'saved' };
  };
}

/** Registers all six RPC fakes at once — pass as `createFakeSupabaseClient(db,
 * makeSeasonScheduleDraftRpcHandlers())`. */
export function makeSeasonScheduleDraftRpcHandlers(): Record<string, RpcHandler> {
  return {
    generate_season_schedule_draft: makeGenerate(),
    save_season_schedule_draft: makeSave(),
    delete_season_schedule_draft: makeDelete(),
    confirm_season_schedule_draft: makeConfirm(),
    rollback_season_schedule_draft: makeRollback(),
    set_season_format_settings: makeSetFormatSettings(),
  };
}
