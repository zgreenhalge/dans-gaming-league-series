import {
  extractSeasonNumber,
  includesSeasonKind,
  isPlayedScore,
} from '../util';
import { computeH2H, resolveH2HPickedBy, type H2HData, type H2HMatchInput } from '../h2h';
import { mapSlug } from '../maps';
import type { Faction } from '../types';
import { getSeasons } from './seasons';
import { getPlayersById } from './player';
import { batchedIn, getWeekLookup } from './_shared';
import { effectivePickedMap } from '../veto';

// The rating scorers and the rankings built on them live in `../h2h-ratings.ts` (pure and
// client-safe); re-exported so every `import { duoBlendedScorer } from '@/lib/queries'` keeps resolving.
export * from '../h2h-ratings';


// ─── H2H data layer ──────────────────────────────────────────────────────────
//
// Powers the H2H tab on the Statistics page, the Map detail page, and the
// match scouting report. The aggregation core (`computeH2H`) lives in
// `../h2h.ts` — client-bundle-safe (no supabase import) — so the Statistics and
// Map pages, which already load full match history client-side for their
// other tabs, can compute H2H directly from it and honor a live season filter
// instead of a static server-fetched snapshot. `getH2HData` below is the
// DB-backed entry point for pages that don't already hold that data (player
// page, season page, match scouting) — see `docs/patterns.md` re: extracting
// shared aggregation logic instead of duplicating it.
//
// Types re-exported here so every existing `import { H2HData } from '@/lib/queries'` keeps resolving.
export type {
  MatchRosterPlayer,
  DuoMatchSummary,
  RivalMatchSummary,
  DuoStats,
  H2HPlayerStats,
  H2HStats,
  H2HMapStat,
  H2HData,
} from '../h2h';
import { persistentQuery } from './_persistentCache';

/**
 * Resolved season selection for H2H — mirrors how `CareerStatsView` resolves
 * `useSeasonFilter()` state, so H2H's "career" mode stays consistent with the
 * leaderboard's. Pass `filter: 'career'` for every season, or a season ID for
 * that season alone; `includeRegular`/`includeGauntlet` pick which of a
 * season's matches count.
 */
export interface H2HSeasonSelection {
  filter: 'career' | number;
  includeRegular: boolean;
  includeGauntlet: boolean;
  map?: string;
}

/**
 * Computes head-to-head relationship data — partner records (`duos`) and
 * opponent records (`rivals`) — for the given resolved season selection.
 * Only played matches count (see `isPlayedScore`). Fetches the raw match/stat
 * rows and delegates the actual aggregation to `computeH2H` (`../h2h.ts`).
 */
export async function getH2HData(selection: H2HSeasonSelection): Promise<H2HData> {
  const seasons = await getSeasons();
  const seasonIds = selection.filter === 'career' ? seasons.map((s) => s.id) : [selection.filter];
  if (seasonIds.length === 0) return { duos: [], rivals: [], players: [] };

  const [weekLookup, players] = await Promise.all([
    getWeekLookup(seasonIds),
    getPlayersById(),
  ]);
  const weekIds = [...weekLookup]
    .filter(([, w]) => includesSeasonKind(w.phase === 'playoffs', selection.includeRegular, selection.includeGauntlet))
    .map(([id]) => id);
  if (weekIds.length === 0) return { duos: [], rivals: [], players: [] };
  const seasonNumberById = new Map(seasons.map((s) => [s.id, extractSeasonNumber(s.name)]));

  type MatchRow = {
    id: number;
    week_id: number;
    match_number: number;
    is_playoff_game: boolean;
    final_score: string | null;
    pre_match_win_prob: number | null;
    shirts_pick: string | null;
    skins_pick: string | null;
    skins_starting_side: 'CT' | 'T' | null;
  };
  const matches = await batchedIn<MatchRow>(
    'matches',
    'week_id',
    weekIds,
    'id, week_id, match_number, is_playoff_game, final_score, pre_match_win_prob, shirts_pick, skins_pick, skins_starting_side',
  );
  const playedMatches = matches.filter((m) => isPlayedScore(m.final_score));
  if (playedMatches.length === 0) return { duos: [], rivals: [], players: [] };

  const mapFilter = selection.map ? mapSlug(selection.map) : null;
  const filteredMatches = mapFilter
    ? playedMatches.filter((m) => mapSlug(effectivePickedMap(m) ?? '') === mapFilter)
    : playedMatches;

  type StatRow = {
    match_id: number;
    player_id: number;
    faction: Faction;
    kills: number;
    assists: number | null;
    deaths: number;
    adr: number;
    damage: number | null;
    is_win: boolean;
    rounds_won: number;
    rounds_played: number;
  };
  const stats = await batchedIn<StatRow>(
    'player_match_stats',
    'match_id',
    filteredMatches.map((m) => m.id),
    'match_id, player_id, faction, kills, assists, deaths, adr, damage, is_win, rounds_won, rounds_played',
  );
  const statsByMatch = new Map<number, StatRow[]>();
  for (const s of stats) {
    const list = statsByMatch.get(s.match_id) ?? [];
    list.push(s);
    statsByMatch.set(s.match_id, list);
  }

  const matchInputs: H2HMatchInput[] = [];
  for (const m of filteredMatches) {
    const roster = statsByMatch.get(m.id) ?? [];
    if (roster.length === 0) continue;
    const week = weekLookup.get(m.week_id);
    const seasonId = week?.season_id ?? -1;
    matchInputs.push({
      matchId: m.id,
      weekNumber: week?.week_number ?? 0,
      matchNumber: m.match_number,
      seasonNumber: seasonNumberById.get(seasonId) ?? null,
      isGauntlet: m.is_playoff_game,
      map: effectivePickedMap(m),
      shirtsWinProb: m.pre_match_win_prob,
      pickedBy: resolveH2HPickedBy(m.shirts_pick, m.skins_pick),
      startingSide: m.skins_starting_side,
      finalScore: m.final_score,
      roster: roster.map((r) => ({
        player_id: r.player_id,
        faction: r.faction,
        kills: r.kills,
        assists: r.assists ?? 0,
        deaths: r.deaths,
        adr: r.adr,
        damage: r.damage ?? 0,
        is_win: r.is_win,
        rounds_won: r.rounds_won,
        rounds_played: r.rounds_played,
      })),
    });
  }

  return computeH2H(matchInputs, players);
}

/**
 * `getH2HData({filter: 'career', includeRegular: true, includeGauntlet: true})`, persisted across
 * requests (see `persistentQuery()`). Every match page's scouting report calls this identical
 * selection (its Friendship/Rivalry ratings need the true league-wide `duos`/`rivals` to normalize
 * against, not a per-match subset — see `duoBlendedScorer`/`rivalBlendedScorer` in
 * `../h2h-ratings.ts`), so this is one canonical computation shared across every match page load
 * instead of a fresh full-league scan on each one.
 */
export const getCareerH2HDataCached = persistentQuery('getCareerH2HDataCached', () =>
  getH2HData({ filter: 'career', includeRegular: true, includeGauntlet: true }),
);
