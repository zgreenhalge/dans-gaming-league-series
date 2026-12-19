// Resolve the inputs `buildReplay()` needs for a match, from the DB.
//
// Shared by the in-app dispatch path and the `replay-extract` Action script (run via
// `tsx`), so the roster/side/target-rounds resolution lives in exactly one place.
// Mirrors the roster assembly in `POST /api/matches/[id]/demo/parse`.

import type { SupabaseClient } from '@supabase/supabase-js';
import type { RosterEntry } from '../demoParser';
import type { Side } from './types';
import { effectivePickedMap, seasonVetoFormat } from '../veto';
import { playsKnifeRound } from '../side-selection';
import type { ScrimSideChoice } from '../scrim-matches';

/** Rounds to win for a match with no season to set `target_win_rounds` — a scrim match. */
export const DEFAULT_TARGET_WIN_ROUNDS = 13;

export interface ReplayInputs {
  map: string;
  /** The stored side SKINS start on — `null` for a knife-round match, whose side the demo decides. */
  skinsSide: Side | null;
  targetWinRounds: number;
  roster: RosterEntry[];
  /** A knife round decides sides (`playsKnifeRound()`), so the demo opens with one and the side is
   *  known only from the demo until the score is written. See `BuildReplayInput.includeKnifeRound`. */
  knifeRound: boolean;
  /** `matches.scheduled_at`, unparsed — feeds `demoBaseName()`'s date component (`matchzy.ts`). */
  scheduledAt: string | null;
}

export async function getReplayInputs(
  supabaseAdmin: SupabaseClient,
  matchId: number,
): Promise<ReplayInputs> {
  const [{ data: matchRow, error: matchErr }, { data: matchStats }] = await Promise.all([
    supabaseAdmin
      .from('matches')
      .select('id, shirts_pick, skins_pick, skins_starting_side, scheduled_at, scrim_side_choice, weeks(seasons(target_win_rounds, is_gauntlet, format_settings))')
      .eq('id', matchId)
      .maybeSingle(),
    supabaseAdmin
      .from('player_match_stats')
      .select('player_id, faction')
      .eq('match_id', matchId),
  ]);

  if (matchErr) throw new Error(`Failed to read match ${matchId}: ${matchErr.message}`);
  if (!matchRow) throw new Error(`Match ${matchId} not found`);

  const match = matchRow as {
    shirts_pick: string | null;
    skins_pick: string | null;
    skins_starting_side: Side | null;
    scheduled_at: string | null;
    scrim_side_choice: ScrimSideChoice | null;
    weeks: unknown;
  };

  const weeksArr = Array.isArray(match.weeks) ? match.weeks : [match.weeks];
  const firstWeek = weeksArr[0] as { seasons: unknown } | undefined;
  const seasonsArr = Array.isArray(firstWeek?.seasons) ? firstWeek!.seasons : [firstWeek?.seasons];
  const firstSeason = seasonsArr[0] as { target_win_rounds?: number; is_gauntlet?: boolean; format_settings?: unknown } | undefined;
  const targetWinRounds = firstSeason?.target_win_rounds ?? DEFAULT_TARGET_WIN_ROUNDS;
  const vetoFormat = firstSeason
    ? seasonVetoFormat({ is_gauntlet: firstSeason.is_gauntlet ?? false, format_settings: firstSeason.format_settings })
    : null;
  const knifeRound = playsKnifeRound({ ...match, veto_format: vetoFormat });

  const allStats = (matchStats ?? []) as { player_id: number; faction: string }[];
  const playerIds = allStats.map((s) => s.player_id);
  const { data: playerDetails } = await supabaseAdmin
    .from('players')
    .select('id, name, steam_id, steam_nickname')
    .in('id', playerIds);

  const playerMap = new Map(
    ((playerDetails ?? []) as {
      id: number;
      name: string;
      steam_id: string | null;
      steam_nickname: string | null;
    }[]).map((p) => [p.id, p]),
  );

  const roster: RosterEntry[] = allStats.map((s) => {
    const p = playerMap.get(s.player_id);
    return {
      player_id: s.player_id,
      faction: s.faction as 'SHIRTS' | 'SKINS',
      steam_id: p?.steam_id ?? null,
      name: p?.name ?? `#${s.player_id}`,
      steam_nickname: p?.steam_nickname ?? null,
    };
  });

  return {
    map: effectivePickedMap(match) ?? '',
    // A knife round's side comes from the demo every time it is parsed, so a re-parse never anchors on
    // the side an earlier score stored.
    skinsSide: knifeRound ? null : match.skins_starting_side,
    targetWinRounds,
    roster,
    knifeRound,
    scheduledAt: match.scheduled_at,
  };
}
