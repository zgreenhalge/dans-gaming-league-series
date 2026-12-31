// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords, emptyRecord, type PlayerRecord, type ScorecardMatch } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData, type H2HPlayerStats } from './h2h';
import {
  ADR_COLUMN, allStats, alsoNotable, comparison, gauntletLink, headlineCard, listed, playedGames, playerOf,
  playersInLaterRounds, RECORD_STATS, ref, regularsOf, roundName, streaks, timelineMatch, WIN_RECORD,
  type Column, type PlayedGame, type PlayerRow, type Stat,
} from './recap-shared';
import type { RecapPlayer, RecapStory, RecapTable, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { avgOf, deriveAdr, deriveKd, ordinal } from './util';

export interface SubplotInput {
  /** The canonically sorted regular-season standings. */
  standings: LeaderboardRowWithId[];
  weeks: WeekWithMatches[];
  rounds: GauntletRound[];
}

const MAX_ROWS = 5;
/** A losing run this long is one worth coming back from. */
const SLUMP = 4;
/** The fewest games a pair's unbroken record can rest on. */
const MIN_PAIR_GAMES = 2;
/** Teammate records count only in a season where some pair teamed up more often than this. */
const TEAMMATE_REPEATS = 2;
/** Gauntlet rounds a player has to advance through for a deep run. */
const DEEP_RUN_ADVANCES = 2;
/** Gauntlet games a player needs before their averages there are compared. */
const MIN_HERO_GAMES = 2;
/** Games a player needs before their only win or only loss stands out. */
const MIN_ONE_OFF_GAMES = 6;

type Row = RecapTable['rows'][number];
/** A row about two players, with the figures behind it. */
interface PairRow {
  row: Row;
  compare: RecapTable;
}

/** `id`'s figures over those of `matches` they played. */
const figuresOf = (id: number, matches: ScorecardMatch[]) => aggregatePlayerRecords(matches).get(id) ?? emptyRecord(id, '');

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose place and ADR rank among regulars sit at least a third of them apart, on opposite
 *  halves of the field, widest gap first. The finish and ADR rank shown count everyone in the
 *  standings. */
function againstTheNumbers(games: PlayedGame[], standings: LeaderboardRowWithId[], better: boolean): PlayerRow[] {
  const regulars = regularsOf(standings);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  const average = (value: (r: LeaderboardRowWithId) => number) => avgOf(regulars.map(value));
  /** The mean ADR of everyone who played alongside `id`. */
  const teammatesAdr = (id: number) => {
    const mates = games.flatMap((g) => {
      const own = g.stats.find((s) => s.player_id === id);
      return own ? g.stats.filter((s) => s.faction === own.faction && s.player_id !== id) : [];
    });
    return deriveAdr({
      total_damage: mates.reduce((sum, s) => sum + s.damage, 0),
      total_rounds_played: mates.reduce((sum, s) => sum + s.rounds_played, 0),
    });
  };
  const sideOf = (r: LeaderboardRowWithId) => ({ rwr_percentage: r.rwr_percentage, kd_ratio: r.kd_ratio, adr: r.overall_adr, mates: teammatesAdr(r.player_id) });
  type Side = ReturnType<typeof sideOf>;
  const league: Side = {
    rwr_percentage: average((r) => r.rwr_percentage),
    kd_ratio: average((r) => r.kd_ratio),
    adr: average((r) => r.overall_adr),
    mates: average((r) => teammatesAdr(r.player_id)),
  };
  const stats: Stat<Side>[] = [...RECORD_STATS, { label: "Teammates' ADR", value: (t) => t.mates.toFixed(2) }];
  /** Equal ADRs share a rank. */
  const adrRankIn = (field: LeaderboardRowWithId[], r: LeaderboardRowWithId) => 1 + field.filter((o) => o.overall_adr > r.overall_adr).length;
  return regulars
    .map((r, i) => {
      const [place, adrRank] = [i + 1, adrRankIn(regulars, r)];
      return { r, place, adrRank, gap: better ? place - adrRank : adrRank - place };
    })
    .filter((p) => p.gap >= minGap && (better ? p.place > regulars.length / 2 : p.place <= Math.ceil(regulars.length / 2)))
    .sort((a, b) => b.gap - a.gap)
    .map(({ r }) => ({
      player: playerOf(r),
      cells: [ordinal(standings.indexOf(r) + 1), r.overall_adr.toFixed(2), ordinal(adrRankIn(standings, r))],
      compare: comparison([r.player_name, 'Average'], [sideOf(r), league], stats, 1),
    }));
}

/** A game of either phase, as a losing run is followed through it. */
interface SeasonGame {
  /** Its week, or its gauntlet round. */
  when: string;
  link: RecapText;
  stats: (RecapPlayer & { is_win: boolean })[];
  match: ScorecardMatch;
}

/** Every game of the season in the order played. */
function seasonGames(games: PlayedGame[], rounds: GauntletRound[]): SeasonGame[] {
  return [
    ...games.map((g) => ({ ...g, when: `Wk ${g.weekNumber}`, link: timelineMatch(g) })),
    ...rounds.flatMap((r) => r.matches.map((m) => ({ when: roundName(r), link: gauntletLink(m), match: m, stats: allStats(m) }))),
  ];
}

/** The wins that ended a long losing run, longest run first, one row per player. */
function redemption(games: SeasonGame[]): PlayerRow[] {
  const told = new Set<number>();
  return streaks(games, false)
    .filter((s) => s.games.length >= SLUMP && s.brokenBy)
    .sort((a, b) => b.games.length - a.games.length)
    .flatMap(({ player, games: run, brokenBy }) => {
      const id = player.player_id;
      if (told.has(id)) return [];
      told.add(id);
      const sides: [PlayerRecord, PlayerRecord] = [
        figuresOf(id, run.map((g) => g.match)),
        figuresOf(id, [brokenBy!.match]),
      ];
      return [{
        player: playerOf(player),
        detail: brokenBy!.link,
        cells: [String(run.length), brokenBy!.when],
        compare: comparison(['The run', 'The win'], sides, RECORD_STATS, 0),
      }];
    });
}

/** Players with exactly one regular-season loss (or one win), and the game it came in, most matches
 *  first. */
function oneOffs(games: PlayedGame[], standings: LeaderboardRowWithId[], lost: boolean): PlayerRow[] {
  return standings
    .filter((r) => r.matches_played >= MIN_ONE_OFF_GAMES && (lost ? r.matches_lost : r.matches_won) === 1)
    .sort((a, b) => b.matches_played - a.matches_played)
    .flatMap((r) => {
      const g = games.find((g) => g.stats.some((s) => s.player_id === r.player_id && s.is_win !== lost));
      if (!g) return [];
      const rest = games.filter((o) => o !== g && o.stats.some((s) => s.player_id === r.player_id));
      const sides: [PlayerRecord, PlayerRecord] = [
        figuresOf(r.player_id, [g.match]),
        figuresOf(r.player_id, rest.map((o) => o.match)),
      ];
      return [{
        player: playerOf(r),
        detail: timelineMatch(g),
        cells: [record(r), `Wk ${g.weekNumber}`],
        compare: comparison(lost ? ['That loss', 'The wins'] : ['That win', 'The losses'], sides, RECORD_STATS, 1),
      }];
    });
}

/** The pairs with an unbroken record, most games first. The bar is more than half the most games any
 *  pair had that way, so it follows how often the season's length lets a pair meet. */
function unbroken<T>(pairs: T[], games: (p: T) => number, wins: (p: T) => number): T[] {
  const bar = Math.max(MIN_PAIR_GAMES, Math.floor(Math.max(0, ...pairs.map(games)) / 2) + 1);
  return pairs
    .filter((p) => games(p) >= bar && (wins(p) === 0 || wins(p) === games(p)))
    .sort((a, b) => games(b) - games(a));
}

/** Two players' figures over the games a pair record covers. */
function pairComparison(names: [string, string], stats: [H2HPlayerStats, H2HPlayerStats], muted?: 0 | 1): RecapTable {
  const sideOf = (t: H2HPlayerStats) => ({ rwr_percentage: t.rwr, kd_ratio: deriveKd({ total_kills: t.kills, total_deaths: t.deaths }), adr: t.adr });
  return comparison(names, [sideOf(stats[0]), sideOf(stats[1])], RECORD_STATS, muted);
}

/** Teammates who won (or lost) every game they played together. */
function partners({ duos }: H2HData, player: (id: number) => RecapPlayer, won: boolean): PairRow[] {
  if (Math.max(0, ...duos.map((d) => d.gamesPlayed)) <= TEAMMATE_REPEATS) return [];
  return unbroken(duos, (d) => d.gamesPlayed, (d) => d.wins)
    .filter((d) => d.wins > 0 === won)
    .map((d) => {
      const [a, b] = [player(d.playerA), player(d.playerB)];
      return {
        row: { label: listed([[ref(a)], [ref(b)]]), cells: [`${d.wins}-${d.losses}`] },
        compare: { ...pairComparison([a.player_name, b.player_name], [d.aStats, d.bStats]), caption: `${d.wins}-${d.losses} together` },
      };
    });
}

/** A player who lost every meeting with one opponent. */
function nemesis({ rivals }: H2HData, player: (id: number) => RecapPlayer): PlayerRow[] {
  return unbroken(rivals, (r) => r.meetings, (r) => r.aWins).map((r) => {
    const aWon = r.aWins > 0;
    const [winner, loser] = [player(aWon ? r.playerA : r.playerB), player(aWon ? r.playerB : r.playerA)];
    const [theirs, own] = aWon ? [r.aStats, r.bStats] : [r.bStats, r.aStats];
    return {
      player: loser,
      detail: ['vs ', ref(winner)],
      cells: [`0-${r.meetings}`],
      compare: pairComparison([loser.player_name, winner.player_name], [own, theirs], 1),
    };
  });
}

/** A player's regular season beside their gauntlet; nothing without a regular season to compare. */
function phases(games: PlayedGame[], id: number, run: PlayerRecord): RecapTable | undefined {
  const season = figuresOf(id, games.map((g) => g.match));
  if (season.matches_played === 0) return undefined;
  return comparison(['Season', 'Gauntlet'], [season, run], [WIN_RECORD, ...RECORD_STATS], 0);
}

/** Players who advanced two or more gauntlet rounds, by advancements then rounds won. Playing a round
 *  and then a later one is an advancement, so being seeded into a late round earns none. */
function deepRuns(games: PlayedGame[], rounds: GauntletRound[]): PlayerRow[] {
  // A round counts for a player who plays it and then a later one.
  const later = playersInLaterRounds(rounds);
  const advanced = new Map<number, number>();
  rounds.forEach((round, i) => {
    for (const id of aggregatePlayerRecords(round.matches).keys()) {
      if (later[i].has(id)) advanced.set(id, (advanced.get(id) ?? 0) + 1);
    }
  });
  return [...aggregatePlayerRecords(rounds.flatMap((r) => r.matches)).values()]
    .map((run) => ({ run, advances: advanced.get(run.player_id) ?? 0 }))
    .filter((p) => p.advances >= DEEP_RUN_ADVANCES)
    .sort((a, b) => b.advances - a.advances || b.run.rounds_won - a.run.rounds_won)
    .map(({ run, advances }) => ({
      player: playerOf(run),
      cells: [String(advances), String(run.rounds_won), run.rwr_percentage.toFixed(1)],
      compare: phases(games, run.player_id, run),
    }));
}

/** Regulars with a higher ADR and K/D in the gauntlet than in the regular season, biggest ADR gain
 *  first. */
function gauntletHeroes(games: PlayedGame[], standings: LeaderboardRowWithId[], rounds: GauntletRound[]): PlayerRow[] {
  const gauntlet = aggregatePlayerRecords(rounds.flatMap((r) => r.matches));
  return regularsOf(standings)
    .flatMap((r) => {
      const run = gauntlet.get(r.player_id);
      if (!run || run.matches_played < MIN_HERO_GAMES) return [];
      const adrGain = run.adr - r.overall_adr;
      const kdGain = run.kd_ratio - deriveKd(r);
      return adrGain > 0 && kdGain > 0 ? [{ r, run, adrGain, kdGain }] : [];
    })
    .sort((a, b) => b.adrGain - a.adrGain)
    .map(({ r, run, adrGain, kdGain }) => ({
      player: playerOf(r),
      cells: [run.adr.toFixed(2), `+${adrGain.toFixed(2)}`, `+${kdGain.toFixed(2)}`],
      compare: phases(games, r.player_id, run),
    }));
}

const RECORD: Column = { label: 'W-L', title: 'Match Record (Wins–Losses)' };

/** A card about pairs of players: the strongest one's figures side by side, then the rest. */
function pairCard(title: string, pairs: PairRow[]): RecapStory | null {
  const [top, ...others] = pairs.slice(0, MAX_ROWS);
  if (!top) return null;
  return {
    title,
    tables: [top.compare, ...(others.length === 0 ? [] : [alsoNotable([RECORD], others.map((p) => p.row))])],
  };
}

/** A card for every category with something to say. */
export function findSubplots({ standings, weeks, rounds }: SubplotInput): RecapStory[] {
  const games = playedGames(weeks);
  const stats = [...games.flatMap((g) => g.stats), ...rounds.flatMap((r) => r.matches.flatMap(allStats))];
  const names = new Map(stats.map((s) => [s.player_id, { name: s.player_name, steam_avatar_url: null }]));
  const player = (id: number): RecapPlayer => ({ player_id: id, player_name: names.get(id)!.name });
  const h2h = computeH2H([...scheduleToH2HInput(weeks, null), ...gauntletRoundsToH2HInput(rounds, null)], names);
  const finish: Column = { label: 'Finish' };
  const adrRank: Column = { label: 'ADR rank' };
  const card = (title: string, columns: Column[], rows: PlayerRow[]) => headlineCard(title, columns, rows.slice(0, MAX_ROWS));
  return [
    card('Redemption', [{ label: 'Losses', title: 'Losses in a row' }, { label: 'Ended' }], redemption(seasonGames(games, rounds))),
    card('Deep run', [{ label: 'Advanced' }, { label: 'Rounds won' }, { label: 'RWR%', title: 'Round Win Rate' }], deepRuns(games, rounds)),
    card('Gauntlet hero', [ADR_COLUMN, { label: 'ADR gain' }, { label: 'K/D gain' }], gauntletHeroes(games, standings, rounds)),
    card('Better than the record', [finish, ADR_COLUMN, adrRank], againstTheNumbers(games, standings, true)),
    card('Winning anyway', [finish, ADR_COLUMN, adrRank], againstTheNumbers(games, standings, false)),
    card('The one that got away', [RECORD, { label: 'Week' }], oneOffs(games, standings, true)),
    card('One to remember', [RECORD, { label: 'Week' }], oneOffs(games, standings, false)),
    pairCard('Unbeaten together', partners(h2h, player, true)),
    pairCard('Bad chemistry', partners(h2h, player, false)),
    card('Nemesis', [{ label: 'Meetings' }], nemesis(h2h, player)),
  ].filter((s) => s !== null);
}
