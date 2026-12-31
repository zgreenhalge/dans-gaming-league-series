// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords, emptyRecord, type PlayerRecord, type ScorecardMatch } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData } from './h2h';
import { gameScore, listed, matchLink, playedGames, playerOf, ref, regularsOf, streaks, type PlayedGame } from './recap-shared';
import type { RecapPlayer, RecapStory, RecapTable, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { deriveAdr, deriveKd, ordinal, parseScore, weekLabel } from './util';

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
  detail?: RecapText | RecapText[];
  cells: string[];
  /** The figures behind the row, shown when it headlines its card. */
  compare: RecapTable;
}
/** A row about two players, with the figures behind it. */
interface PairRow {
  row: Row;
  compare: RecapTable;
}

/** A stat line of a comparison table. */
interface Stat<T> {
  label: string;
  value: (t: T) => string;
}

const WIN_RECORD: Stat<PlayerRecord> = { label: 'Record', value: (r) => `${r.wins}-${r.losses}` };
const RECORD_STATS: Stat<PlayerRecord>[] = [
  { label: 'Round win %', value: (r) => r.rwr_percentage.toFixed(1) },
  { label: 'K/D', value: (r) => r.kd_ratio.toFixed(2) },
  { label: 'ADR', value: (r) => r.adr.toFixed(2) },
];

/** Two sides of a story, one column each, as the first-half against second-half cards are laid out.
 *  `muted` greys the side the card isn't about. */
function comparison<T>(columns: [string, string], sides: [T, T], stats: Stat<T>[], muted: 0 | 1): RecapTable {
  return {
    columns: columns.map((label, i) => ({ label, muted: i === muted })),
    rows: stats.map((s) => ({ label: s.label, cells: sides.map(s.value) })),
  };
}

/** `id`'s figures over those of `matches` they played. */
const figuresOf = (id: number, matches: ScorecardMatch[]) => aggregatePlayerRecords(matches).get(id) ?? emptyRecord(id, '');

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose place and ADR rank among regulars sit at least a third of them apart, on opposite
 *  halves of the field, widest gap first. The finish shown is the standings' own. */
function againstTheNumbers(games: PlayedGame[], standings: LeaderboardRowWithId[], better: boolean): PlayerRow[] {
  const regulars = regularsOf(standings);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  const average = (value: (r: LeaderboardRowWithId) => number) => regulars.reduce((sum, r) => sum + value(r), 0) / regulars.length;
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
  type Side = { rwr: number; kd: number; adr: number; mates: number };
  const league: Side = {
    rwr: average((r) => r.rwr_percentage),
    kd: average((r) => r.kd_ratio),
    adr: average((r) => r.overall_adr),
    mates: average((r) => teammatesAdr(r.player_id)),
  };
  const stats: Stat<Side>[] = [
    { label: 'Round win %', value: (t) => t.rwr.toFixed(1) },
    { label: 'K/D', value: (t) => t.kd.toFixed(2) },
    { label: 'ADR', value: (t) => t.adr.toFixed(2) },
    { label: "Teammates' ADR", value: (t) => t.mates.toFixed(2) },
  ];
  return regulars
    // Equal ADRs share a rank.
    .map((r, i) => ({ r, place: i + 1, adrRank: 1 + regulars.filter((o) => o.overall_adr > r.overall_adr).length }))
    .filter((p) => (better ? p.place - p.adrRank : p.adrRank - p.place) >= minGap)
    .filter((p) => (better ? p.place > regulars.length / 2 : p.place <= Math.ceil(regulars.length / 2)))
    .sort((a, b) => Math.abs(b.place - b.adrRank) - Math.abs(a.place - a.adrRank))
    .map(({ r, adrRank }) => ({
      player: playerOf(r),
      cells: [ordinal(standings.indexOf(r) + 1), r.overall_adr.toFixed(2), ordinal(adrRank)],
      compare: comparison(
        [r.player_name, 'Average'],
        [{ rwr: r.rwr_percentage, kd: r.kd_ratio, adr: r.overall_adr, mates: teammatesAdr(r.player_id) }, league],
        stats,
        1,
      ),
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
  match: ScorecardMatch;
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
        match: m,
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
      const id = player.player_id;
      if (told.has(id)) return [];
      told.add(id);
      const played = games.filter((g) => g.stats.some((s) => s.player_id === id));
      const end = played.indexOf(brokenBy!);
      const sides: [PlayerRecord, PlayerRecord] = [
        figuresOf(id, played.slice(end - length, end).map((g) => g.match)),
        figuresOf(id, [brokenBy!.match]),
      ];
      return [{
        player: playerOf(player),
        detail: brokenBy!.link,
        cells: [String(length), brokenBy!.when],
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
        detail: matchLink(g.matchId, gameScore(g), g.map),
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
function pairComparison(names: [string, string], a: H2HData['duos'][number]['aStats'], b: typeof a, muted: 0 | 1): RecapTable {
  return comparison(names, [a, b], [
    { label: 'Round win %', value: (t) => t.rwr.toFixed(1) },
    { label: 'K/D', value: (t) => deriveKd({ total_kills: t.kills, total_deaths: t.deaths }).toFixed(2) },
    { label: 'ADR', value: (t) => t.adr.toFixed(2) },
  ], muted);
}

/** Teammates who won (or lost) every game they played together. */
function partners({ duos }: H2HData, player: (id: number) => RecapPlayer, won: boolean): PairRow[] {
  if (Math.max(0, ...duos.map((d) => d.gamesPlayed)) <= TEAMMATE_REPEATS) return [];
  return unbroken(duos, (d) => d.gamesPlayed, (d) => d.wins)
    .filter((d) => d.wins > 0 === won)
    .map((d) => {
      const [a, b] = [player(d.playerA), player(d.playerB)];
      const compare = pairComparison([a.player_name, b.player_name], d.aStats, d.bStats, 1);
      return {
        row: { label: listed([[ref(a)], [ref(b)]]), cells: [`${d.wins}-${d.losses}`] },
        compare: { ...compare, caption: `${d.wins}-${d.losses} together`, columns: compare.columns.map((c) => ({ ...c, muted: false })) },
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
      compare: pairComparison([loser.player_name, winner.player_name], own, theirs, 1),
    };
  });
}

/** A player's regular season beside their gauntlet. */
function phases(games: PlayedGame[], id: number, run: PlayerRecord): RecapTable {
  const season = figuresOf(id, games.map((g) => g.match));
  return comparison(['Season', 'Gauntlet'], [season, run], [WIN_RECORD, ...RECORD_STATS], 0);
}

/** Players who advanced two or more gauntlet rounds, by advancements then rounds won. Playing a round
 *  and then a later one is an advancement, so being seeded into a late round earns none. */
function deepRuns(games: PlayedGame[], rounds: GauntletRound[]): PlayerRow[] {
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
      const kdGain = run.kd_ratio - r.kd_ratio;
      return adrGain > 0 && kdGain > 0 ? [{ r, run, adrGain, kdGain }] : [];
    })
    .sort((a, b) => b.adrGain - a.adrGain)
    .map(({ r, run, adrGain, kdGain }) => ({
      player: playerOf(r),
      cells: [run.adr.toFixed(2), `+${adrGain.toFixed(2)}`, `+${kdGain.toFixed(2)}`],
      compare: phases(games, r.player_id, run),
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
    tables: [top.compare, ...(others.length === 0 ? [] : [{
      caption: 'Also notable',
      columns,
      rows: others.map(({ player, detail, cells }) => ({ label: ref(player), detail, cells })),
    }])],
  };
}

/** A card about pairs of players: the strongest one's figures side by side, then the rest. */
function pairCard(title: string, subtitle: string, pairs: PairRow[]): RecapStory | null {
  const [top, ...others] = pairs.slice(0, MAX_ROWS);
  if (!top) return null;
  return {
    title,
    subtitle,
    tables: [top.compare, ...(others.length === 0 ? [] : [{ caption: 'Also notable', columns: [RECORD], rows: others.map((p) => p.row) }])],
  };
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
    headlineCard('Deep run', 'Advanced two or more gauntlet rounds', [{ label: 'Advanced' }, { label: 'Rounds won' }, { label: 'RWR%', title: 'Round Win Rate' }], deepRuns(games, rounds)),
    headlineCard('Gauntlet hero', 'Raised their game in the gauntlet', [ADR, { label: 'ADR gain' }, { label: 'K/D gain' }], gauntletHeroes(games, standings, rounds)),
    headlineCard('Better than the record', 'A high ADR on a low finish', [finish, ADR, adrRank], againstTheNumbers(games, standings, true)),
    headlineCard('Winning anyway', 'A high finish on a low ADR', [finish, ADR, adrRank], againstTheNumbers(games, standings, false)),
    headlineCard('The one that got away', 'Lost only once', [RECORD, { label: 'Week' }], oneOffs(games, standings, true)),
    headlineCard('One to remember', 'Won only once', [RECORD, { label: 'Week' }], oneOffs(games, standings, false)),
    pairCard('Unbeaten together', 'Never lost as teammates', partners(h2h, player, true)),
    pairCard('Bad chemistry', 'Never won as teammates', partners(h2h, player, false)),
    headlineCard('Nemesis', 'Never beat them', [{ label: 'Meetings' }], nemesis(h2h, player)),
  ].filter((s) => s !== null);
}
