// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData } from './h2h';
import { gameScore, listed, matchLink, playedGames, playerOf, ref, regularsOf, streaks, type PlayedGame } from './recap-shared';
import type { RecapPlayer, RecapStory, RecapTable, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { ordinal, parseScore, weekLabel } from './util';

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
/** A row about one player, which a card can also headline. */
interface PlayerRow {
  player: RecapPlayer;
  detail?: RecapText;
  cells: string[];
}

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose place and ADR rank among regulars sit at least a third of them apart, on opposite
 *  halves of the field, widest gap first. The finish shown is the standings' own. */
function againstTheNumbers(standings: LeaderboardRowWithId[], better: boolean): PlayerRow[] {
  const regulars = regularsOf(standings);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  return regulars
    // Equal ADRs share a rank.
    .map((r, i) => ({ r, place: i + 1, adrRank: 1 + regulars.filter((o) => o.overall_adr > r.overall_adr).length }))
    .filter((p) => (better ? p.place - p.adrRank : p.adrRank - p.place) >= minGap)
    .filter((p) => (better ? p.place > regulars.length / 2 : p.place <= Math.ceil(regulars.length / 2)))
    .sort((a, b) => Math.abs(b.place - b.adrRank) - Math.abs(a.place - a.adrRank))
    .map(({ r, adrRank }) => ({
      player: playerOf(r),
      cells: [ordinal(standings.indexOf(r) + 1), r.overall_adr.toFixed(2), ordinal(adrRank)],
    }));
}

/** A game of either phase, as a losing run is followed through it. */
interface SeasonGame {
  matchId: number;
  /** The regular-season week, or a number after the last one for a gauntlet round. */
  weekNumber: number;
  /** Its week, or its gauntlet round. */
  when: string;
  link: RecapText;
  stats: (RecapPlayer & { is_win: boolean })[];
}

/** Every game of the season in the order played. */
function seasonGames(games: PlayedGame[], rounds: GauntletRound[]): SeasonGame[] {
  const lastWeek = Math.max(0, ...games.map((g) => g.weekNumber));
  return [
    ...games.map((g) => ({ ...g, when: `Wk ${g.weekNumber}`, link: matchLink(g.matchId, gameScore(g), g.map) })),
    ...rounds.flatMap((r) =>
      r.matches.map((m) => ({
        matchId: m.id,
        weekNumber: lastWeek + r.round_number,
        when: r.is_final_round ? 'Final' : weekLabel(r.round_number, true),
        link: matchLink(m.id, gameScore(parseScore(m.final_score!)!), effectivePickedMap(m)),
        stats: [...m.shirts_stats, ...m.skins_stats],
      })),
    ),
  ];
}

/** The wins that ended a long losing run, longest run first, one row per player. */
function redemption(games: SeasonGame[]): PlayerRow[] {
  const told = new Set<number>();
  return streaks(games, false)
    .filter((s) => s.length >= SLUMP && s.brokenBy)
    .sort((a, b) => b.length - a.length)
    .flatMap(({ player, length, brokenBy }) => {
      if (told.has(player.player_id)) return [];
      told.add(player.player_id);
      return [{ player: playerOf(player), detail: brokenBy!.link, cells: [String(length), brokenBy!.when] }];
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
      return [{ player: playerOf(r), detail: matchLink(g.matchId, gameScore(g), g.map), cells: [record(r), `Wk ${g.weekNumber}`] }];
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

/** Teammates who won (or lost) every game they played together. */
function partners({ duos }: H2HData, player: (id: number) => RecapPlayer, won: boolean): Row[] {
  if (Math.max(0, ...duos.map((d) => d.gamesPlayed)) <= TEAMMATE_REPEATS) return [];
  return unbroken(duos, (d) => d.gamesPlayed, (d) => d.wins)
    .filter((d) => d.wins > 0 === won)
    .map((d) => ({
      label: listed([[ref(player(d.playerA))], [ref(player(d.playerB))]]),
      cells: [`${d.wins}-${d.losses}`],
    }));
}

/** A player who lost every meeting with one opponent. */
function nemesis({ rivals }: H2HData, player: (id: number) => RecapPlayer): Row[] {
  return unbroken(rivals, (r) => r.meetings, (r) => r.aWins).map((r) => {
    const [winner, loser] = r.aWins > 0 ? [r.playerA, r.playerB] : [r.playerB, r.playerA];
    return { label: ref(player(loser)), detail: ['vs ', ref(player(winner))], cells: [`0-${r.meetings}`] };
  });
}

/** Players who advanced two or more gauntlet rounds, by advancements then rounds won. Playing a round
 *  and then a later one is an advancement, so being seeded into a late round earns none. */
function deepRuns(rounds: GauntletRound[]): PlayerRow[] {
  const advanced = new Map<number, number>();
  const later = new Set<number>();
  for (const round of [...rounds].sort((a, b) => b.round_number - a.round_number)) {
    const played = aggregatePlayerRecords(round.matches);
    for (const id of played.keys()) {
      if (later.has(id)) advanced.set(id, (advanced.get(id) ?? 0) + 1);
    }
    for (const id of played.keys()) later.add(id);
  }
  return [...aggregatePlayerRecords(rounds.flatMap((r) => r.matches)).values()]
    .map((run) => ({ run, advances: advanced.get(run.player_id) ?? 0 }))
    .filter((p) => p.advances >= DEEP_RUN_ADVANCES)
    .sort((a, b) => b.advances - a.advances || b.run.rounds_won - a.run.rounds_won)
    .map(({ run, advances }) => ({
      player: playerOf(run),
      cells: [String(advances), String(run.rounds_won), run.rwr_percentage.toFixed(1)],
    }));
}

/** Regulars with a higher ADR and K/D in the gauntlet than in the regular season, biggest ADR gain
 *  first. */
function gauntletHeroes(standings: LeaderboardRowWithId[], rounds: GauntletRound[]): PlayerRow[] {
  const gauntlet = aggregatePlayerRecords(rounds.flatMap((r) => r.matches));
  return regularsOf(standings)
    .flatMap((r) => {
      const run = gauntlet.get(r.player_id);
      if (!run || run.matches_played < MIN_HERO_GAMES) return [];
      const adrGain = run.adr - r.overall_adr;
      const kdGain = run.kd_ratio - r.kd_ratio;
      return adrGain > 0 && kdGain > 0 ? [{ r, run, adrGain, kdGain }] : [];
    })
    .sort((a, b) => b.adrGain - a.adrGain)
    .map(({ r, run, adrGain, kdGain }) => ({
      player: playerOf(r),
      cells: [run.adr.toFixed(2), `+${adrGain.toFixed(2)}`, `+${kdGain.toFixed(2)}`],
    }));
}

type Column = RecapTable['columns'][number];

const ADR: Column = { label: 'ADR', title: 'Average Damage per Round' };
const RECORD: Column = { label: 'W-L', title: 'Match Record (Wins–Losses)' };

/** A card that headlines its strongest player and tables the rest, as Lights Out does. */
function headlineCard(title: string, subtitle: string, columns: Column[], rows: PlayerRow[]): RecapStory | null {
  const [top, ...others] = rows.slice(0, MAX_ROWS);
  if (!top) return null;
  return {
    title,
    subtitle,
    player: top.player,
    figures: top.cells.map((value, i) => ({ ...columns[i], value })),
    detail: top.detail,
    tables: others.length === 0 ? [] : [{
      caption: 'Also notable',
      columns,
      rows: others.map(({ player, detail, cells }) => ({ label: ref(player), detail, cells })),
    }],
  };
}

/** A card about pairs of players, which is a table alone. */
function pairCard(title: string, subtitle: string, rows: Row[]): RecapStory | null {
  return rows.length === 0 ? null : { title, subtitle, tables: [{ columns: [RECORD], rows: rows.slice(0, MAX_ROWS) }] };
}

/** A card for every category with something to say. */
export function findSubplots({ standings, weeks, rounds }: SubplotInput): RecapStory[] {
  const games = playedGames(weeks);
  const stats = [...games.flatMap((g) => g.stats), ...rounds.flatMap((r) => r.matches.flatMap((m) => [...m.shirts_stats, ...m.skins_stats]))];
  const names = new Map(stats.map((s) => [s.player_id, { name: s.player_name, steam_avatar_url: null }]));
  const player = (id: number): RecapPlayer => ({ player_id: id, player_name: names.get(id)!.name });
  const h2h = computeH2H([...scheduleToH2HInput(weeks, null), ...gauntletRoundsToH2HInput(rounds, null)], names);
  const finish: Column = { label: 'Finish' };
  const adrRank: Column = { label: 'ADR rank' };
  return [
    headlineCard('Redemption', 'The wins that ended long losing runs', [{ label: 'Losses', title: 'Losses in a row' }, { label: 'Ended' }], redemption(seasonGames(games, rounds))),
    headlineCard('Deep run', 'Advanced two or more gauntlet rounds', [{ label: 'Advanced' }, { label: 'Rounds won' }, { label: 'RWR%', title: 'Round Win Rate' }], deepRuns(rounds)),
    headlineCard('Gauntlet hero', 'Raised their game in the gauntlet', [ADR, { label: 'ADR gain' }, { label: 'K/D gain' }], gauntletHeroes(standings, rounds)),
    headlineCard('Better than the record', 'A high ADR on a low finish', [finish, ADR, adrRank], againstTheNumbers(standings, true)),
    headlineCard('Winning anyway', 'A high finish on a low ADR', [finish, ADR, adrRank], againstTheNumbers(standings, false)),
    headlineCard('The one that got away', 'Lost only once', [RECORD, { label: 'Week' }], oneOffs(games, standings, true)),
    headlineCard('One to remember', 'Won only once', [RECORD, { label: 'Week' }], oneOffs(games, standings, false)),
    pairCard('Unbeaten together', 'Never lost as teammates', partners(h2h, player, true)),
    pairCard('Bad chemistry', 'Never won as teammates', partners(h2h, player, false)),
    pairCard('Nemesis', 'Never beat them', nemesis(h2h, player)),
  ].filter((s) => s !== null);
}
