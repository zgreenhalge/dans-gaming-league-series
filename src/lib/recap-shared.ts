// What the recap's derivations (`season-recap.ts`, `season-subplots.ts`) both read a season through
// and build cards with: its played games, gauntlet rounds, streaks, qualifying players, how matches
// and lists of players are written, and the card layouts.

import type { PlayerRecord } from './group-scorecard';
import { toSentenceCase } from './maps';
import { effectivePickedMap } from './veto';
import { isPlayedScore, parseScore, weekLabel } from './util';
import type { RecapPlayer, RecapStory, RecapTable, RecapText } from './season-recap';
import type { GauntletMatch, GauntletPlayerStat, GauntletRound, RosterStat, WeekWithMatches } from './stage-types';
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

export const timelineMatch = (g: PlayedGame) => matchLink(g.matchId, gameScore(g), g.map);

export const allStats = (m: GauntletMatch): GauntletPlayerStat[] => [...m.shirts_stats, ...m.skins_stats];

/** A played gauntlet match, as `matchLink()` names it. */
export const gauntletLink = (m: GauntletMatch) => matchLink(m.id, gameScore(parseScore(m.final_score!)!), effectivePickedMap(m));

export const roundName = (round: GauntletRound) => (round.is_final_round ? 'Final' : weekLabel(round.round_number, true));

/** For each of `rounds`, in order, the players who play in a later one. */
export function playersInLaterRounds(rounds: GauntletRound[]): Set<number>[] {
  return rounds.map((_, i) => new Set(rounds.slice(i + 1).flatMap((r) => r.matches.flatMap(allStats).map((s) => s.player_id))));
}

/** What a streak is read from: who won a game. */
interface StreakGame {
  stats: (RecapPlayer & { is_win: boolean })[];
}

export interface Streak<G extends StreakGame> {
  player: RecapPlayer;
  /** The run's games, in order. */
  games: G[];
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
        run.games.push(game);
      } else {
        run = { player: stat, games: [game], brokenBy: null };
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

// ─── Cards ────────────────────────────────────────────────────────────────────

/** A stat line of a comparison table. */
export interface Stat<T> {
  label: string;
  value: (t: T) => string;
}

export const WIN_RECORD: Stat<Pick<PlayerRecord, 'wins' | 'losses'>> = { label: 'Record', value: (r) => `${r.wins}-${r.losses}` };
export const RECORD_STATS: Stat<Pick<PlayerRecord, 'rwr_percentage' | 'kd_ratio' | 'adr'>>[] = [
  { label: 'Round win %', value: (r) => r.rwr_percentage.toFixed(1) },
  { label: 'K/D', value: (r) => r.kd_ratio.toFixed(2) },
  { label: 'ADR', value: (r) => r.adr.toFixed(2) },
];

/** Two sides of a story, one column each, headed by a label or by the player the column is about.
 *  `muted` greys the side the card isn't about. */
export function comparison<T>(columns: [string | RecapPlayer, string | RecapPlayer], sides: [T, T], stats: Stat<T>[], muted?: 0 | 1): RecapTable {
  return {
    columns: columns.map((head, i) => ({
      ...(typeof head === 'string' ? { label: head } : { label: head.player_name, player: playerOf(head) }),
      muted: i === muted,
    })),
    rows: stats.map((s) => ({ label: s.label, cells: sides.map((side) => s.value(side)) })),
  };
}

export type Column = RecapTable['columns'][number];

export const ADR_COLUMN: Column = { label: 'ADR', title: 'Average Damage per Round' };

/** A card's runners-up. */
export const alsoNotable = (columns: Column[], rows: RecapTable['rows']): RecapTable => ({ caption: 'Also notable', columns, rows });

/** A row about one player, which a card can also headline. */
export interface PlayerRow {
  player: RecapPlayer;
  detail?: RecapText | RecapText[];
  cells: string[];
  /** The figures behind the row, shown when it headlines its card. */
  compare?: RecapTable;
}

/** A card that headlines its first row's player and tables the rest; null with no rows. */
export function headlineCard(title: string, columns: Column[], rows: PlayerRow[]): RecapStory | null {
  const [top, ...others] = rows;
  if (!top) return null;
  return {
    title,
    player: playerOf(top.player),
    figures: top.cells.map((value, i) => ({ ...columns[i], value })),
    detail: top.detail,
    tables: [
      ...(top.compare ? [top.compare] : []),
      ...(others.length === 0 ? [] : [alsoNotable(columns, others.map(({ player, detail, cells }) => ({ label: ref(player), detail, cells })))]),
    ],
  };
}
