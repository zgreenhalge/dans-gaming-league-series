// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData } from './h2h';
import { gameScore, listed, matchLink, playedGames, playerOf, ref, regularsOf, streaks, type PlayedGame } from './recap-shared';
import type { RecapPlayer, RecapTable, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { ordinal, parseScore } from './util';

export interface RecapSubplot {
  title: string;
  /** What the title means, in a few words. */
  subtitle: string;
  /** One row per player or pair, strongest first. */
  table: RecapTable;
}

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

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose place and ADR rank among regulars sit at least a third of them apart, on opposite
 *  halves of the field, widest gap first. The finish shown is the standings' own. */
function againstTheNumbers(standings: LeaderboardRowWithId[], better: boolean): Row[] {
  const regulars = regularsOf(standings);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  return regulars
    // Equal ADRs share a rank.
    .map((r, i) => ({ r, place: i + 1, adrRank: 1 + regulars.filter((o) => o.overall_adr > r.overall_adr).length }))
    .filter((p) => (better ? p.place - p.adrRank : p.adrRank - p.place) >= minGap)
    .filter((p) => (better ? p.place > regulars.length / 2 : p.place <= Math.ceil(regulars.length / 2)))
    .sort((a, b) => Math.abs(b.place - b.adrRank) - Math.abs(a.place - a.adrRank))
    .map(({ r, adrRank }) => ({
      label: ref(playerOf(r)),
      cells: [ordinal(standings.indexOf(r) + 1), record(r), r.overall_adr.toFixed(2), ordinal(adrRank)],
    }));
}

/** A game of either phase, as a losing run is followed through it. */
interface SeasonGame {
  matchId: number;
  /** The regular-season week, or a number after the last one for a gauntlet round. */
  weekNumber: number;
  /** Its week, or the gauntlet. */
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
        when: 'Gauntlet',
        link: matchLink(m.id, gameScore(parseScore(m.final_score!)!), effectivePickedMap(m)),
        stats: [...m.shirts_stats, ...m.skins_stats],
      })),
    ),
  ];
}

/** The wins that ended a long losing run, longest run first, one row per player. */
function redemption(games: SeasonGame[]): Row[] {
  const told = new Set<number>();
  return streaks(games, false)
    .filter((s) => s.length >= SLUMP && s.brokenBy)
    .sort((a, b) => b.length - a.length)
    .flatMap(({ player, length, brokenBy }) => {
      if (told.has(player.player_id)) return [];
      told.add(player.player_id);
      return [{ label: ref(player), detail: [brokenBy!.link, ` · ${brokenBy!.when}`], cells: [String(length)] }];
    });
}

/** Players with exactly one regular-season loss (or one win), and the game it came in, most matches
 *  first. */
function oneOffs(games: PlayedGame[], standings: LeaderboardRowWithId[], lost: boolean): Row[] {
  return standings
    .filter((r) => r.matches_played >= MIN_ONE_OFF_GAMES && (lost ? r.matches_lost : r.matches_won) === 1)
    .sort((a, b) => b.matches_played - a.matches_played)
    .flatMap((r) => {
      const g = games.find((g) => g.stats.some((s) => s.player_id === r.player_id && s.is_win !== lost));
      if (!g) return [];
      return [{ label: ref(playerOf(r)), detail: [matchLink(g.matchId, gameScore(g), g.map), ` · Wk ${g.weekNumber}`], cells: [record(r)] }];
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
function deepRuns(rounds: GauntletRound[]): Row[] {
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
      label: ref(playerOf(run)),
      cells: [String(advances), String(run.rounds_won), run.rwr_percentage.toFixed(1)],
    }));
}

/** Regulars with a higher ADR and K/D in the gauntlet than in the regular season, biggest ADR gain
 *  first. */
function gauntletHeroes(standings: LeaderboardRowWithId[], rounds: GauntletRound[]): Row[] {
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
      label: ref(playerOf(r)),
      cells: [run.adr.toFixed(2), `+${adrGain.toFixed(2)}`, run.kd_ratio.toFixed(2), `+${kdGain.toFixed(2)}`],
    }));
}

/** Every category with something to say, each holding its strongest lines. */
export function findSubplots({ standings, weeks, rounds }: SubplotInput): RecapSubplot[] {
  const games = playedGames(weeks);
  const stats = [...games.flatMap((g) => g.stats), ...rounds.flatMap((r) => r.matches.flatMap((m) => [...m.shirts_stats, ...m.skins_stats]))];
  const names = new Map(stats.map((s) => [s.player_id, { name: s.player_name, steam_avatar_url: null }]));
  const player = (id: number): RecapPlayer => ({ player_id: id, player_name: names.get(id)!.name });
  const h2h = computeH2H([...scheduleToH2HInput(weeks, null), ...gauntletRoundsToH2HInput(rounds, null)], names);
  const category = (title: string, subtitle: string, columns: string[], rows: Row[]) => ({
    title,
    subtitle,
    table: { columns: columns.map((label) => ({ label })), rows: rows.slice(0, MAX_ROWS) },
  });
  const against = ['Finish', 'W-L', 'ADR', 'ADR rank'];
  return [
    category('Redemption', 'The win that ended a long losing run', ['Losses in a row'], redemption(seasonGames(games, rounds))),
    category('Deep run', 'Advanced two or more gauntlet rounds', ['Advanced', 'Rounds won', 'RWR%'], deepRuns(rounds)),
    category('Gauntlet hero', 'Higher ADR and K/D than in the regular season', ['Gauntlet ADR', 'ADR gain', 'Gauntlet K/D', 'K/D gain'], gauntletHeroes(standings, rounds)),
    category('Better than the record', 'High ADR, low finish', against, againstTheNumbers(standings, true)),
    category('Winning anyway', 'High finish, low ADR', against, againstTheNumbers(standings, false)),
    category('The one that got away', 'Lost only once', ['W-L'], oneOffs(games, standings, true)),
    category('One to remember', 'Won only once', ['W-L'], oneOffs(games, standings, false)),
    category('Unbeaten together', 'Never lost as teammates', ['W-L'], partners(h2h, player, true)),
    category('Bad chemistry', 'Never won as teammates', ['W-L'], partners(h2h, player, false)),
    category('Nemesis', 'Never beat them', ['W-L'], nemesis(h2h, player)),
  ].filter((s) => s.table.rows.length > 0);
}
