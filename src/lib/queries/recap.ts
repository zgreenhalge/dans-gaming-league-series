import { buildSeasonRecap, type SeasonRecap } from '../season-recap';
import type { Season } from '../types';
import { extractSeasonNumber } from '../util';
import { getSeasonEhogRatings } from './ehog';
import { getAllGauntletSummaries, getGauntletRounds } from './gauntlet';
import { getSeasonLeaderboard } from './leaderboard';
import { getSeasonSchedule } from './schedule';
import { getSeasons } from './seasons';

export interface SeasonRecapView extends SeasonRecap {
  seasonName: string;
  /** Each player's EHOG rating after their last rated match of the season, either phase. */
  ehogRatings: Record<number, number>;
  /** The season open for signup that follows this one, if there is one. */
  nextSeason: { id: number; name: string } | null;
}

/** Whether every phase the season has is finished. */
export function isSeasonOver(season: Season): boolean {
  return season.regular.status === 'ARCHIVED' && (!season.playoffs || season.playoffs.status === 'ARCHIVED');
}

/** The recap shows for a finished season, held back while its superlatives vote is still open so it
 *  lands with the results. */
export function isRecapReady(season: Season, poll: { isOpen: boolean } | null): boolean {
  return isSeasonOver(season) && !poll?.isOpen;
}

/** The `UPCOMING` season with the lowest season number above `season`'s. */
export function findNextSeason(season: Season, seasons: Season[]): Season | null {
  const number = (s: Season) => extractSeasonNumber(s.name) ?? s.id;
  return (
    seasons
      .filter((s) => s.regular.status === 'UPCOMING' && number(s) > number(season))
      .sort((a, b) => number(a) - number(b))[0] ?? null
  );
}

export async function getSeasonRecap(season: Season): Promise<SeasonRecapView> {
  const [standings, weeks, rounds, summaries, seasons, ehogRatings] = await Promise.all([
    getSeasonLeaderboard(season.id),
    getSeasonSchedule(season.id),
    getGauntletRounds(season.id),
    getAllGauntletSummaries(),
    getSeasons(),
    getSeasonEhogRatings(season.id),
  ]);
  const champion = summaries.get(season.id)?.champion;
  const next = findNextSeason(season, seasons);
  return {
    ...buildSeasonRecap({
      standings,
      weeks,
      rounds,
      champion: champion ? { player_id: champion.player_id, player_name: champion.name } : null,
      targetWinRounds: season.regular.target_win_rounds,
      gauntletTargetWinRounds: (season.playoffs ?? season.regular).target_win_rounds,
    }),
    seasonName: season.name,
    ehogRatings,
    nextSeason: next ? { id: next.id, name: next.name } : null,
  };
}
