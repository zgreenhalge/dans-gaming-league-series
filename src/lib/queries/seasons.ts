import { cache } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getAdminClient } from '../supabase-admin';
import type { PhaseName, Player, Season, SeasonPhase } from '../types';
import { allMatchesPlayed, extractSeasonNumber, isGauntletUnderway, isRegularUnderway } from '../util';
import { computeH2H, scheduleToH2HInput, type H2HData } from '../h2h';
import { getPlayersById } from './player';
import { asPage, batchedIn, fetchAllPages, matchIdsForSeasons, resolveAllMatches } from './_shared';
import { getMatchScoresForWeeks, getSeasonSchedule, type WeekWithMatches } from './schedule';
import { getSeasonEhogRatings } from './ehog';
import { getAllSabremetrics, hasSeasonSabremetrics, type SabremetricMatchRow } from './sabremetrics';
import { getAllMatchRounds, type MatchRoundRow } from './rounds';
import { getAllMatchKills, type MatchKillRow } from './kills';
import { getAllWeaponClassStats, getAllEconomyStats, type WeaponClassMatchRow, type EconomyMatchRow } from './weaponStats';
import { persistentQuery } from './_persistentCache';

type SeasonRow = Omit<Season, 'regular' | 'playoffs' | 'schedule_confirmed'>;
type PhaseRow = SeasonPhase & { season_id: number; phase: PhaseName };

/** A `seasons` row and its `season_phases` rows as one `Season`. */
function toSeason(row: SeasonRow, phases: PhaseRow[], scheduled: Set<number>): Season {
  const regular = phases.find((p) => p.phase === 'regular');
  if (!regular) throw new Error(`Season ${row.id} has no regular phase`);
  // A match moves a phase past `UPCOMING`, so only a `LOCKED` one needs its weeks read to say.
  const schedule_confirmed = regular.status === 'LOCKED' ? scheduled.has(row.id) : regular.status !== 'UPCOMING';
  return { ...row, schedule_confirmed, regular, playoffs: phases.find((p) => p.phase === 'playoffs') ?? null };
}

export interface SeasonRosterEntry {
  player_id: number;
  player_name: string;
  steam_avatar_url: string | null;
  discord_id: string | null;
}

/** Optional `client` per docs/recipes.md's query-helper recipe. `persistentQuery()`-wrapped so
 *  the root layout's own read (feeds `SideNav`) and a page's separate read of the same table share one
 *  Supabase read — same reasoning as `getSeason()` below. */
export const getSeasons = persistentQuery('getSeasons', async (client?: SupabaseClient): Promise<Season[]> => {
  const db = client ?? getAdminClient();
  const [rows, phases] = await Promise.all([
    fetchAllPages<SeasonRow>((from, to) => asPage(db.from('seasons').select('*').order('id').range(from, to))),
    fetchAllPages<PhaseRow>((from, to) =>
      asPage(db.from('season_phases').select('*').order('season_id').order('phase').range(from, to)),
    ),
  ]);
  const lockedIds = phases.filter((p) => p.phase === 'regular' && p.status === 'LOCKED').map((p) => p.season_id);
  const weeks = lockedIds.length === 0 ? [] : await fetchAllPages<{ season_id: number }>((from, to) =>
    asPage(db.from('weeks').select('season_id').eq('phase', 'regular').in('season_id', lockedIds).order('id').range(from, to)),
  );
  const scheduled = new Set(weeks.map((w) => w.season_id));
  return rows.map((row) => toSeason(row, phases.filter((p) => p.season_id === row.id), scheduled));
});

/** The season whose regular season is underway (`isRegularUnderway()`), one with a played game
 *  first, or `null` if none is. Ties resolve to the lowest id, the same as the home page's own pick. */
export async function getActiveRegularSeason(client?: SupabaseClient): Promise<Season | null> {
  const seasons = await getSeasons(client);
  return pickRegularSeason(seasons);
}

function pickRegularSeason(seasons: Season[]): Season | null {
  return seasons.find((s) => s.regular.status === 'ACTIVE') ?? seasons.find(isRegularUnderway) ?? null;
}

/** The season behind the home page's standings and what to say about it. */
export interface HomeStandingsSeason {
  season: Season;
  /** The regular season is running (`ACTIVE`); otherwise it is the latest finished one. */
  live: boolean;
}

/** Which seasons the home page's panels read. */
export interface HomeSeasons {
  /** The season with a played regular season underway, or, with no gauntlet underway, one whose
   *  confirmed schedule is unplayed; the Upcoming Games source. */
  regular: Season | null;
  /** The first season with a seeded or running gauntlet; the Upcoming Games source when `regular` is `null`. */
  gauntlet: Season | null;
  /** The standings source: `regular`, else the most recently finished regular season (highest
   *  season number), else `null` — a league whose only seasons are upcoming has no standings. */
  standings: HomeStandingsSeason | null;
}

/** Resolves "which season is current" for the home page once, so the games and the standings
 *  share one rule. */
export function resolveHomeSeasons(seasons: Season[]): HomeSeasons {
  const active = seasons.find((s) => s.regular.status === 'ACTIVE') ?? null;
  const gauntlet = seasons.find(isGauntletUnderway) ?? null;
  // A confirmed schedule with nothing played yields games but no standings.
  const regular = active ?? (gauntlet ? null : pickRegularSeason(seasons));

  const standingsSeason =
    active ??
    seasons
      .filter((s) => s.regular.status === 'ARCHIVED')
      .sort((a, b) => (extractSeasonNumber(b.name) ?? b.id) - (extractSeasonNumber(a.name) ?? a.id))[0];
  const standings: HomeStandingsSeason | null = standingsSeason
    ? {
        season: standingsSeason,
        live: standingsSeason.regular.status === 'ACTIVE',
      }
    : null;
  return { regular, gauntlet, standings };
}

/** The scores of every match in one phase of a season. */
async function getPhaseMatchScores(db: SupabaseClient, seasonId: number, phase: PhaseName) {
  const { data: weeks, error } = await db.from('weeks').select('id').eq('season_id', seasonId).eq('phase', phase);
  if (error) throw error;
  return getMatchScoresForWeeks(db, ((weeks ?? []) as { id: number }[]).map((w) => w.id));
}

/** True if the phase has a schedule (at least one week/match exists) and every match in it has a
 * played score. A season with no matches yet is never "fully played". The shared ground truth for
 * "is this season actually done" — deliberately independent of the phase's `status`, which tracks the
 * admin-visible lifecycle stage and can move (e.g. a reset gauntlet reverting the regular phase
 * to `ACTIVE`) without the season's own match history changing. */
export async function isSeasonFullyPlayed(seasonId: number, phase: PhaseName, client?: SupabaseClient): Promise<boolean> {
  return allMatchesPlayed(await getPhaseMatchScores(client ?? getAdminClient(), seasonId, phase));
}

/** `persistentQuery()`-wrapped so a route that reads it from both `generateMetadata` and the page
 *  component (e.g. `seasons/[id]/page.tsx`) shares one Supabase read. */
export async function getSeason(id: number, client?: SupabaseClient): Promise<Season | null> {
  return (await getSeasons(client)).find((s) => s.id === id) ?? null;
}

/** A season's explicit roster (`season_players`) — the pre-match-history source of who's on a
 * season before any matches exist to derive it from. Sorted by player name. */
export const getSeasonRoster = persistentQuery('getSeasonRoster', async (seasonId: number): Promise<SeasonRosterEntry[]> => {
  const [{ data, error }, resolvedPlayersById] = await Promise.all([
    getAdminClient().from('season_players').select('player_id').eq('season_id', seasonId),
    getPlayersById(),
  ]);
  if (error) throw error;

  const rows = (data ?? []) as { player_id: number }[];
  const entries: SeasonRosterEntry[] = [];
  for (const r of rows) {
    const player = resolvedPlayersById.get(r.player_id);
    // A roster is a flat list — a row referencing a player_id missing from playersById is simply
    // omitted, unlike getSeasonScheduleDraft()'s player() helper, which throws on the equivalent
    // case. That's deliberate, not an inconsistency to reconcile: a list tolerates one fewer row
    // fine, but a schedule draft's match slot can't render at all without a real player in it.
    if (!player) continue;
    entries.push({
      player_id: r.player_id,
      player_name: player.name,
      steam_avatar_url: player.steam_avatar_url,
      discord_id: player.discord_id,
    });
  }
  return entries.sort((a, b) => a.player_name.localeCompare(b.player_name));
});

/** Ids of the seasons a player is on the explicit roster (`season_players`) of — what "have I
 *  signed up for this season" means while a season is UPCOMING. */
export const getPlayerRosterSeasonIds = persistentQuery('getPlayerRosterSeasonIds', async (playerId: number): Promise<Set<number>> => {
  const { data, error } = await getAdminClient().from('season_players').select('season_id').eq('player_id', playerId);
  if (error) throw error;
  return new Set((data ?? []).map((r) => (r as { season_id: number }).season_id));
});

/** The player count a season is headlined with. The leaderboard holds only players with a result,
 *  so before any the roster is the count. */
export async function getSeasonPlayerCount(seasonId: number, leaderboard: readonly unknown[]): Promise<number> {
  return leaderboard.length || (await getSeasonRoster(seasonId)).length;
}

/** Everyone currently part of a season, unioning `season_players` with anyone who already has a
 *  scheduled or played regular-season match under it (`resolveAllMatches()` → `player_match_stats`). `season_players`
 *  alone is the pre-schedule signup list; once a schedule exists, a season's real participants are
 *  whoever it actually rostered into matches — which for a season imported or scheduled without ever
 *  writing `season_players` rows (e.g. a historically-imported season) is the *only* place that
 *  membership is recorded. Used wherever "is this player currently part of the season" needs to be
 *  right regardless of which stage produced that membership — the `@Participants` Discord role sync
 *  (`discord-roles.ts`, `season-lifecycle.ts`), not `getSeasonRoster()`'s own callers (the roster
 *  editor, schedule generation), which specifically want the raw pre-schedule signup list. */
export async function getSeasonParticipants(seasonId: number, playersById?: Map<number, Player>): Promise<SeasonRosterEntry[]> {
  const [roster, resolvedPlayersById, allMatches] = await Promise.all([
    getSeasonRoster(seasonId),
    playersById ?? getPlayersById(),
    resolveAllMatches(),
  ]);

  const byId = new Map(roster.map((r) => [r.player_id, r]));
  const matchIds = allMatches.filter((m) => m.season_id === seasonId && !m.is_playoff_game).map((m) => m.id);
  if (matchIds.length > 0) {
    const statRows = await batchedIn<{ player_id: number }>('player_match_stats', 'match_id', matchIds, 'player_id');
    for (const { player_id } of statRows) {
      if (byId.has(player_id)) continue;
      const player = resolvedPlayersById.get(player_id);
      if (!player) continue;
      byId.set(player_id, {
        player_id,
        player_name: player.name,
        steam_avatar_url: player.steam_avatar_url,
        discord_id: player.discord_id,
      });
    }
  }
  return [...byId.values()].sort((a, b) => a.player_name.localeCompare(b.player_name));
}

/** Ids of the players who played in a season — on a match with a played score, in either phase
 *  (`matchIdsForSeasons()`). `cache()`-wrapped on `seasonId` alone so every caller in one request
 *  shares the stats read. */
const getSeasonPlayedPlayerIds = cache(async (seasonId: number): Promise<number[]> => {
  const playedMatchIds = await matchIdsForSeasons([seasonId]);
  if (playedMatchIds.length === 0) return [];
  const statRows = await batchedIn<{ player_id: number }>('player_match_stats', 'match_id', playedMatchIds, 'player_id');
  return [...new Set(statRows.map((r) => r.player_id))];
});

/** Players who actually played in a season (see `getSeasonPlayedPlayerIds()`). Narrower than
 *  `getSeasonParticipants()`, which also counts a rostered player whose matches are still unplayed;
 *  this is the "took part" signal the post-season survey and superlatives vote gate on. Sorted by
 *  player name. */
export const getSeasonPlayedPlayers = persistentQuery('getSeasonPlayedPlayers', async (seasonId: number): Promise<SeasonRosterEntry[]> => {
  const [playerIds, resolvedPlayersById] = await Promise.all([getSeasonPlayedPlayerIds(seasonId), getPlayersById()]);
  const entries: SeasonRosterEntry[] = [];
  for (const playerId of playerIds) {
    const player = resolvedPlayersById.get(playerId);
    if (!player) continue;
    entries.push({
      player_id: playerId,
      player_name: player.name,
      steam_avatar_url: player.steam_avatar_url,
      discord_id: player.discord_id,
    });
  }
  return entries.sort((a, b) => a.player_name.localeCompare(b.player_name));
});

/** Whether `playerId` is among a season's played players (`getSeasonPlayedPlayers()`'s result) — the one
 *  eligibility predicate the survey and superlatives gates and views all share. */
export function hasPlayedSeason(played: SeasonRosterEntry[], playerId: number): boolean {
  return played.some((p) => p.player_id === playerId);
}

export interface RegularSeasonLightView {
  schedule: WeekWithMatches[];
  h2hData: H2HData;
  ehogRatings: Record<number, number>;
  /** Whether this season has at least one match with parsed sabremetrics — decides whether the
   *  Advanced Stats tab shows at all, independent of whether `SeasonStatsView` has been fetched yet
   *  (see `hasSeasonSabremetrics()`, `sabremetrics.ts`). */
  hasAdvancedStats: boolean;
}

/** The Stats/Advanced Stats sub-tab fields for either season kind — identical shape for a regular
 *  season and a gauntlet, so `gauntlet.ts`'s own `getGauntletSeasonStatsView()` reuses this type
 *  directly rather than declaring a byte-for-byte duplicate. */
export interface SeasonStatsView {
  sabremetrics: SabremetricMatchRow[];
  matchRounds: MatchRoundRow[];
  matchKills: MatchKillRow[];
  matchWeaponClassStats: WeaponClassMatchRow[];
  matchEconomyStats: EconomyMatchRow[];
}

/** The season detail page's Regular Season tab fields needed regardless of which sub-tab is
 *  showing — the Leaderboard, H2H, Groups, and Schedule sub-tabs all render from this alone.
 *  Distinct from `SeasonStatsView` (the Stats/Advanced Stats sub-tabs' own per-match fields, the
 *  most expensive queries this app runs), which is fetched lazily, client-side, only once one of
 *  those two sub-tabs is actually opened — see `getRegularSeasonStatsView()` below and
 *  `SeasonTabView`. `seasonNumber` is accepted rather than re-resolved here since every caller (the
 *  page's own initial render, the lazy tab-switch route) already has it in hand. */
export const getRegularSeasonLightView = persistentQuery('getRegularSeasonLightView', async (
  seasonId: number,
  seasonNumber: number | null,
): Promise<RegularSeasonLightView> => {
  const [schedule, ehogRatings, hasAdvancedStats, playersById] = await Promise.all([
    getSeasonSchedule(seasonId),
    getSeasonEhogRatings(seasonId, 'regular'),
    hasSeasonSabremetrics(seasonId, 'regular'),
    getPlayersById(),
  ]);
  // Computed from `schedule` — already fetched above — instead of a second, redundant
  // getH2HData() round-trip over the same matches.
  const h2hData = computeH2H(scheduleToH2HInput(schedule, seasonNumber), playersById);
  return { schedule, h2hData, ehogRatings, hasAdvancedStats };
});

/** One phase's `SeasonStatsView`, read by both season kinds' own cached queries. */
export async function loadSeasonStatsView(seasonId: number, phase: PhaseName): Promise<SeasonStatsView> {
  const [sabremetrics, matchRounds, matchKills, matchWeaponClassStats, matchEconomyStats] = await Promise.all([
    getAllSabremetrics(seasonId, phase),
    getAllMatchRounds(seasonId, phase),
    getAllMatchKills(seasonId, undefined, undefined, phase),
    getAllWeaponClassStats(seasonId, undefined, undefined, phase),
    getAllEconomyStats(seasonId, undefined, undefined, phase),
  ]);
  return { sabremetrics, matchRounds, matchKills, matchWeaponClassStats, matchEconomyStats };
}

/** The Regular Season tab's Stats/Advanced Stats sub-tab fields — see `RegularSeasonLightView`'s
 *  own doc comment for why these are split out and fetched separately, lazily. */
export const getRegularSeasonStatsView = persistentQuery('getRegularSeasonStatsView', (seasonId: number): Promise<SeasonStatsView> =>
  loadSeasonStatsView(seasonId, 'regular'));
