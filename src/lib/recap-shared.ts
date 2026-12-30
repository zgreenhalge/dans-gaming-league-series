// What the recap's derivations (`season-recap.ts`, `season-subplots.ts`) both read a season through:
// its played games, streaks, qualifying players, and how matches and lists of players are written.

import { toSentenceCase } from './maps';
import { effectivePickedMap } from './veto';
import { isPlayedScore, parseScore } from './util';
import type { RecapPlayer, RecapText } from './season-recap';
import type { RosterStat, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';

export interface PlayedGame {
  matchId: number;
  weekNumber: number;
  matchNumber: number;
  map: string | null;
  shirts: number;
  skins: number;
  rounds: number;
  stats: RosterStat[];
  /** The match itself, for the scorecard rollup. */
  match: WeekWithMatches['matches'][number];
}

export const playerOf = (p: RecapPlayer): RecapPlayer => ({ player_id: p.player_id, player_name: p.player_name });
export const ref = (p: RecapPlayer): RecapText => ({ player: playerOf(p) });

/** `items` as a sentence list: "A", "A and B", "A, B and C". */
export function listed(items: RecapText[][]): RecapText[] {
  return items.flatMap((item, i) => {
    if (i === 0) return item;
    return [i === items.length - 1 ? ' and ' : ', ', ...item];
  });
}

export function playedGames(weeks: WeekWithMatches[]): PlayedGame[] {
  return weeks.flatMap((w) =>
    w.matches.flatMap((m) => {
      const score = isPlayedScore(m.final_score) ? parseScore(m.final_score) : null;
      if (!score) return [];
      return [{
        matchId: m.id,
        weekNumber: w.week_number,
        matchNumber: m.match_number,
        map: effectivePickedMap(m),
        shirts: score.shirts,
        skins: score.skins,
        rounds: score.shirts + score.skins,
        stats: [...m.shirts_stats, ...m.skins_stats],
        match: m,
      }];
    }),
  ).sort((a, b) => a.weekNumber - b.weekNumber || a.matchNumber - b.matchNumber);
}

export const gameScore = (g: { shirts: number; skins: number }) => `${Math.max(g.shirts, g.skins)}-${Math.min(g.shirts, g.skins)}`;

/** How the timeline names a match, everywhere it mentions one: "13-7 on Memento", linked. */
export const matchLink = (matchId: number, score: string, map: string | null): RecapText => ({
  matchId,
  label: `${score}${map ? ` on ${toSentenceCase(map)}` : ''}`,
});

/** What a streak is read from: a game's week and who won it. */
interface StreakGame {
  weekNumber: number;
  stats: (RecapPlayer & { is_win: boolean })[];
}

export interface Streak<G extends StreakGame = PlayedGame> {
  player: RecapPlayer;
  from: number;
  to: number;
  length: number;
  /** The player's next game, which ended the run; null when the run was never broken. */
  brokenBy: G | null;
}

/** Every run of consecutive wins (or losses) across each player's own games; byes don't break one. */
export function streaks<G extends StreakGame>(games: G[], win: boolean): Streak<G>[] {
  const byPlayer = new Map<number, { game: G; stat: G['stats'][number] }[]>();
  for (const game of games) {
    for (const stat of game.stats) {
      byPlayer.set(stat.player_id, [...(byPlayer.get(stat.player_id) ?? []), { game, stat }]);
    }
  }
  return [...byPlayer.values()].flatMap((results) => {
    const runs: Streak<G>[] = [];
    let run: Streak<G> | null = null;
    for (const { game, stat } of results) {
      if (stat.is_win !== win) {
        if (run) run.brokenBy = game;
        run = null;
      } else if (run) {
        run.to = game.weekNumber;
        run.length += 1;
      } else {
        run = { player: stat, from: game.weekNumber, to: game.weekNumber, length: 1, brokenBy: null };
        runs.push(run);
      }
    }
    return runs;
  });
}

/** Players with at least half as many matches as the busiest one (rounded up). */
export function regularsOf(standings: LeaderboardRowWithId[]): LeaderboardRowWithId[] {
  const minGames = Math.ceil(Math.max(0, ...standings.map((r) => r.matches_played)) / 2);
  return standings.filter((r) => r.matches_played >= minGames);
}
