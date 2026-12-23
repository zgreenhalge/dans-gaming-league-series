import { getAdminClient } from '../supabase-admin';
import { resolveMatchSeasons, fetchAllPages, asPage, fetchPmsFactionLookup, type PmsFactionRow, buildPlayerFactionsAndRoster, getRoundSides, type RoundSideInfo, phaseMatchIds } from './_shared';
import type { RoundCondition, PhaseName } from '../types';
import { deriveNinjaDefuseRounds, type NinjaVictim } from './kills';
import { persistentQuery } from './_persistentCache';

export { getRoundSides, type RoundSideInfo };

export interface MatchRoundRow {
  match_id: number;
  season_id: number;
  round_number: number;
  winner_side: 'CT' | 'T';
  shirts_side: 'CT' | 'T';
  /** Null only for a `match_rounds` row predating this column, or a parser miss — see
   *  `aggregateWinConditions()` (`src/lib/mapSideStats.ts`), which excludes those rounds rather
   *  than guessing a condition. */
  win_reason: RoundCondition | null;
  /** True for a defuse win with at least one T-side player still alive — see
   *  `deriveNinjaDefuseRounds()` (`queries/kills.ts`). Always false for every other `win_reason`. */
  ninja: boolean;
}

type RawRoundRow = {
  match_id: number;
  round_number: number;
  winner_side: string;
  shirts_side: string;
  win_reason: string | null;
};

type RawKillVictimRow = { match_id: number; round_number: number; victim_player_match_stats_id: number };

type RoundOutcomeRow = Omit<MatchRoundRow, 'season_id'>;

/** Turns raw `match_rounds` rows into round outcomes, resolving `ninja` per round
 *  (`deriveNinjaDefuseRounds()`), which needs `match_kills`/`player_match_stats` faction data beyond
 *  `match_rounds` itself. Takes the rows already fetched, so it serves one match, a night or every
 *  match at once. */
function toRoundOutcomes(roundRows: RawRoundRow[], killRows: RawKillVictimRow[], pmsFactionRows: PmsFactionRow[]): RoundOutcomeRow[] {
  const pmsFactionLookup = new Map(pmsFactionRows.map((r) => [r.id, r]));
  const victims: NinjaVictim[] = [];
  for (const k of killRows) {
    const pms = pmsFactionLookup.get(k.victim_player_match_stats_id);
    if (!pms) continue;
    victims.push({ match_id: k.match_id, round_number: k.round_number, victim_player_id: pms.player_id });
  }
  const { playerFactions, rosterByMatch } = buildPlayerFactionsAndRoster(pmsFactionRows);
  // Built inline from `roundRows` (already fetched) rather than a `getRoundSides()` call — that would
  // just re-fetch `match_rounds` a second time for the same rows.
  const roundSides = new Map(roundRows.map((r) => [
    `${r.match_id}:${r.round_number}`,
    { shirtsSide: r.shirts_side as 'CT' | 'T', winnerSide: r.winner_side as 'CT' | 'T' },
  ]));
  const ninjaRounds = deriveNinjaDefuseRounds(
    roundRows.map((r) => ({
      match_id: r.match_id,
      round_number: r.round_number,
      winner_side: r.winner_side as 'CT' | 'T',
      win_reason: r.win_reason as RoundCondition | null,
    })),
    victims,
    roundSides,
    playerFactions,
    rosterByMatch,
  );
  return roundRows.map((r) => ({
    match_id: r.match_id,
    round_number: r.round_number,
    winner_side: r.winner_side as 'CT' | 'T',
    shirts_side: r.shirts_side as 'CT' | 'T',
    win_reason: r.win_reason as RoundCondition | null,
    ninja: ninjaRounds.has(`${r.match_id}:${r.round_number}`),
  }));
}

/** Every recorded round outcome (`match_rounds`), joined to season, for every season at once —
 *  the raw ingredient behind round-win-%-by-side. Flat, ungrouped, matching `getAllMatchKills()`'s
 *  pattern. A round of a match with no season (a scrim match) is left out. Wrapped in
 *  `persistentQuery()`: `getAllMatchRounds()` filters this same season-independent computation down
 *  to `seasonId` rather than each distinct `seasonId` re-running its own `match_rounds`/`match_kills`
 *  scan. */
const fetchAllMatchRoundRows = persistentQuery('fetchAllMatchRoundRows', async (): Promise<MatchRoundRow[]> => {
  const [roundRows, matchSeason, killRows, pmsFactionLookup] = await Promise.all([
    fetchAllPages<RawRoundRow>((from, to) => getAdminClient().from('match_rounds').select('*').order('id').range(from, to)),
    resolveMatchSeasons(),
    fetchAllPages<RawKillVictimRow>((from, to) =>
      asPage(getAdminClient().from('match_kills').select('match_id, round_number, victim_player_match_stats_id').order('id').range(from, to)),
    ),
    fetchPmsFactionLookup(),
  ]);
  const result: MatchRoundRow[] = [];
  for (const r of toRoundOutcomes(roundRows, killRows, [...pmsFactionLookup.values()])) {
    const sid = matchSeason.get(r.match_id);
    if (sid == null) continue;
    result.push({ ...r, season_id: sid });
  }
  return result;
});

/** The round outcomes of the given matches (any kind, a scrim night's among them), in `match_rounds`
 *  order — what `getAllMatchRounds()` gives for a season, scoped to a set of matches instead. */
export async function getMatchRoundOutcomes(matchIds: number[]): Promise<RoundOutcomeRow[]> {
  if (matchIds.length === 0) return [];
  const [roundRows, killRows, pmsFactionLookups] = await Promise.all([
    fetchAllPages<RawRoundRow>((from, to) => getAdminClient().from('match_rounds').select('*').in('match_id', matchIds).order('id').range(from, to)),
    fetchAllPages<RawKillVictimRow>((from, to) =>
      asPage(getAdminClient().from('match_kills').select('match_id, round_number, victim_player_match_stats_id').in('match_id', matchIds).order('id').range(from, to)),
    ),
    Promise.all(matchIds.map((id) => fetchPmsFactionLookup(id))),
  ]);
  return toRoundOutcomes(roundRows, killRows, pmsFactionLookups.flatMap((m) => [...m.values()]));
}

/** `fetchAllMatchRoundRows()` filtered to one season — pass `seasonId` to scope to a single
 *  season, and `phase` to one of its phases; omit both for every season's rounds at once. */
export async function getAllMatchRounds(seasonId?: number, phase?: PhaseName): Promise<MatchRoundRow[]> {
  const [rows, inScope] = await Promise.all([fetchAllMatchRoundRows(), phaseMatchIds(seasonId, phase)]);
  return rows.filter((r) => (seasonId == null || r.season_id === seasonId) && (inScope?.has(r.match_id) ?? true));
}

/** Groups rounds by `match_id` — the shape `aggregatePlayerSideStats()`'s `roundsByMatch` param
 *  and `BasicStatsView`'s per-match lookups both want. */
export function groupRoundsByMatch(rounds: MatchRoundRow[]): Map<number, MatchRoundRow[]> {
  const byMatch = new Map<number, MatchRoundRow[]>();
  for (const r of rounds) {
    let list = byMatch.get(r.match_id);
    if (!list) {
      list = [];
      byMatch.set(r.match_id, list);
    }
    list.push(r);
  }
  return byMatch;
}
