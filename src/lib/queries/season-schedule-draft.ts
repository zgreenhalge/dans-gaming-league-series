import { getAdminClient } from '../supabase-admin';
import type { Player } from '../types';
import { getPlayersById } from './player';
import type { DraftScheduleWeek } from '../season-schedule-validation';

export interface DraftMatchWithPlayers {
  id: number;
  match_number: number;
  pod_number: number | null;
  division: number | null;
  shirts: [Player, Player];
  skins: [Player, Player];
}

export interface DraftWeekWithMatches {
  id: number;
  week_number: number;
  byes: Player[];
  matches: DraftMatchWithPlayers[];
}

/** Whether a season has a schedule draft yet — a cheap existence check for callers (like the season
 * page's generate-vs-edit entry point) that only need a yes/no, not the full player-joined draft
 * `getSeasonScheduleDraft()` returns. */
export async function hasSeasonScheduleDraft(seasonId: number): Promise<boolean> {
  const { data, error } = await getAdminClient()
    .from('season_schedule_draft_weeks')
    .select('id')
    .eq('season_id', seasonId)
    .limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Whether a season's regular schedule is confirmed into real `weeks`. */
export async function hasSeasonSchedule(seasonId: number): Promise<boolean> {
  const { data, error } = await getAdminClient().from('weeks').select('id').eq('season_id', seasonId).eq('phase', 'regular').limit(1);
  if (error) throw error;
  return (data ?? []).length > 0;
}

/** Whether a season's schedule has been generated at all: a matchup draft exists, or it has already
 * been confirmed into real `weeks`. The gate for anything that freezes once the schedule exists. */
export async function isSeasonScheduleGenerated(seasonId: number): Promise<boolean> {
  const [hasDraft, confirmed] = await Promise.all([hasSeasonScheduleDraft(seasonId), hasSeasonSchedule(seasonId)]);
  return hasDraft || confirmed;
}

/** A season's editable schedule draft (`season_schedule_draft_weeks`/`_matches`), fully joined to
 * player rows for display — empty until `generateSeasonScheduleDraft()` (or a hand-built draft)
 * exists for the season. */
export async function getSeasonScheduleDraft(seasonId: number): Promise<DraftWeekWithMatches[]> {
  const [{ data: weekRows, error: weekErr }, playersById] = await Promise.all([
    getAdminClient()
      .from('season_schedule_draft_weeks')
      .select('id, week_number')
      .eq('season_id', seasonId)
      .order('week_number', { ascending: true }),
    getPlayersById(),
  ]);
  if (weekErr) throw weekErr;

  type WeekRow = { id: number; week_number: number };
  const weeks = (weekRows ?? []) as WeekRow[];
  if (weeks.length === 0) return [];

  const weekIds = weeks.map((w) => w.id);
  const [{ data: matchRows, error: matchErr }, { data: byeRows, error: byeErr }] = await Promise.all([
    getAdminClient()
      .from('season_schedule_draft_matches')
      .select('id, draft_week_id, match_number, pod_number, division, shirts_player1_id, shirts_player2_id, skins_player1_id, skins_player2_id')
      .in('draft_week_id', weekIds)
      .order('match_number', { ascending: true }),
    getAdminClient().from('season_schedule_draft_byes').select('draft_week_id, player_id').in('draft_week_id', weekIds),
  ]);
  if (matchErr) throw matchErr;
  if (byeErr) throw byeErr;

  type MatchRow = {
    id: number;
    draft_week_id: number;
    match_number: number;
    pod_number: number | null;
    division: number | null;
    shirts_player1_id: number;
    shirts_player2_id: number;
    skins_player1_id: number;
    skins_player2_id: number;
  };
  const matchesByWeek = new Map<number, MatchRow[]>();
  for (const m of (matchRows ?? []) as MatchRow[]) {
    const list = matchesByWeek.get(m.draft_week_id) ?? [];
    list.push(m);
    matchesByWeek.set(m.draft_week_id, list);
  }

  const byeIdsByWeek = new Map<number, number[]>();
  for (const b of (byeRows ?? []) as { draft_week_id: number; player_id: number }[]) {
    const list = byeIdsByWeek.get(b.draft_week_id) ?? [];
    list.push(b.player_id);
    byeIdsByWeek.set(b.draft_week_id, list);
  }

  // Throws rather than skips (unlike getSeasonRoster()'s equivalent orphan case) because a match
  // slot has no meaningful rendering with a missing player — a roster row can just be omitted, but
  // a draft match can't drop one of its four players and still be a match.
  const player = (id: number): Player => {
    const p = playersById.get(id);
    if (!p) throw new Error(`getSeasonScheduleDraft: player_id ${id} not found`);
    return p;
  };

  return weeks.map((w) => ({
    id: w.id,
    week_number: w.week_number,
    byes: (byeIdsByWeek.get(w.id) ?? []).map(player),
    matches: (matchesByWeek.get(w.id) ?? []).map((m) => ({
      id: m.id,
      match_number: m.match_number,
      pod_number: m.pod_number,
      division: m.division,
      shirts: [player(m.shirts_player1_id), player(m.shirts_player2_id)] as [Player, Player],
      skins: [player(m.skins_player1_id), player(m.skins_player2_id)] as [Player, Player],
    })),
  }));
}

/** Player-joined draft (`getSeasonScheduleDraft()`'s shape) down to the plain-id shape
 * `validateDraftIntegrity()`/`validateDraftCompleteness()`/`saveSeasonScheduleDraft()` operate on —
 * shared by `confirmSeasonScheduleDraft()` and the manual editor page rather than each re-deriving
 * the same player-object-to-id mapping. */
export function toDraftScheduleWeeks(weeks: DraftWeekWithMatches[]): DraftScheduleWeek[] {
  return weeks.map((w) => ({
    week_number: w.week_number,
    bye_player_ids: w.byes.map((b) => b.id),
    matches: w.matches.map((m) => ({
      match_number: m.match_number,
      pod_number: m.pod_number,
      division: m.division,
      shirts: [m.shirts[0].id, m.shirts[1].id] as [number, number],
      skins: [m.skins[0].id, m.skins[1].id] as [number, number],
    })),
  }));
}
