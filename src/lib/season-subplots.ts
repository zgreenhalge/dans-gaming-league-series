// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData } from './h2h';
import { gameScore, listed, matchLink, playedGames, playerOf, ref, regularsOf, streaks, type PlayedGame, type Streak } from './recap-shared';
import type { RecapPlayer, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { ordinal, parseScore } from './util';

export interface RecapSubplot {
  title: string;
  /** What the title means, in a few words. */
  subtitle: string;
  /** Strongest first. */
  lines: RecapText[][];
}

export interface SubplotInput {
  /** The canonically sorted regular-season standings. */
  standings: LeaderboardRowWithId[];
  weeks: WeekWithMatches[];
  rounds: GauntletRound[];
}

const MAX_LINES = 5;
/** A losing run this long is one worth coming back from. */
const SLUMP = 4;
/** The fewest games a pair's unbroken record can rest on. */
const MIN_PAIR_GAMES = 2;
/** Teammate records count only in a season where some pair teamed up more often than this. */
const TEAMMATE_REPEATS = 2;
/** Games a player needs before their only win or only loss stands out. */
const MIN_ONE_OFF_GAMES = 6;

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose place and ADR rank among regulars sit at least a third of them apart, on opposite
 *  halves of the field, widest gap first. The finish printed is the standings' own. */
function againstTheNumbers(standings: LeaderboardRowWithId[], better: boolean): RecapText[][] {
  const regulars = regularsOf(standings);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  return regulars
    // Equal ADRs share a rank.
    .map((r, i) => ({ r, place: i + 1, adrRank: 1 + regulars.filter((o) => o.overall_adr > r.overall_adr).length }))
    .filter((p) => (better ? p.place - p.adrRank : p.adrRank - p.place) >= minGap)
    .filter((p) => (better ? p.place > regulars.length / 2 : p.place <= Math.ceil(regulars.length / 2)))
    .sort((a, b) => Math.abs(b.place - b.adrRank) - Math.abs(a.place - a.adrRank))
    .map(({ r, adrRank }) => {
      const finish = standings.indexOf(r) + 1;
      const player = ref(playerOf(r));
      const adr = `the ${adrRank === 1 ? '' : `${ordinal(adrRank)}-`}best ADR (${r.overall_adr.toFixed(2)})`;
      return better
        ? [player, ` had ${adr} and still finished ${ordinal(finish)}, at ${record(r)}.`]
        : [player, ` finished ${ordinal(finish)}, at ${record(r)}, with only ${adr}.`];
    });
}

/** A game of either phase, as a losing run is followed through it. */
interface SeasonGame {
  matchId: number;
  /** The regular-season week, or a number after the last one for a gauntlet round. */
  weekNumber: number;
  /** When it was played, as a sentence says it. */
  when: string;
  link: RecapText;
  stats: (RecapPlayer & { is_win: boolean })[];
}

/** Every game of the season in the order played. */
function seasonGames(games: PlayedGame[], rounds: GauntletRound[]): SeasonGame[] {
  const lastWeek = Math.max(0, ...games.map((g) => g.weekNumber));
  return [
    ...games.map((g) => ({ ...g, when: `in Week ${g.weekNumber}`, link: matchLink(g.matchId, gameScore(g), g.map) })),
    ...rounds.flatMap((r) =>
      r.matches.map((m) => ({
        matchId: m.id,
        weekNumber: lastWeek + r.round_number,
        when: 'in the gauntlet',
        link: matchLink(m.id, gameScore(parseScore(m.final_score!)!), effectivePickedMap(m)),
        stats: [...m.shirts_stats, ...m.skins_stats],
      })),
    ),
  ];
}

/** The wins that ended a long losing run, longest run first. */
function redemption(games: SeasonGame[]): RecapText[][] {
  const broken = streaks(games, false)
    .filter((s) => s.length >= SLUMP && s.brokenBy)
    .sort((a, b) => b.length - a.length);
  // One line per game, so teammates who both broke a run share it, and one mention per player.
  const byGame = new Map<SeasonGame, Streak<SeasonGame>[]>();
  const told = new Set<number>();
  for (const s of broken) {
    if (told.has(s.player.player_id)) continue;
    told.add(s.player.player_id);
    byGame.set(s.brokenBy!, [...(byGame.get(s.brokenBy!) ?? []), s]);
  }
  return [...byGame].map(([g, runs]) => {
    const ids = new Set(runs.map((s) => s.player.player_id));
    const side = (won: boolean) => g.stats.filter((s) => s.is_win === won && !ids.has(s.player_id)).map((s) => [ref(s)]);
    const mates = side(true);
    return [
      ...listed(runs.map((s) => [ref(s.player), ` snapped a run of ${s.length} straight losses`])),
      ` ${g.when}, `,
      ...(mates.length > 0 ? ['alongside ', ...listed(mates), ' '] : []),
      'over ', ...listed(side(false)), ', ', g.link, '.',
    ];
  });
}

/** Players with exactly one regular-season loss (or one win), and the game it came in, most matches
 *  first. */
function oneOffs(games: PlayedGame[], standings: LeaderboardRowWithId[], lost: boolean): RecapText[][] {
  return standings
    .filter((r) => r.matches_played >= MIN_ONE_OFF_GAMES && (lost ? r.matches_lost : r.matches_won) === 1)
    .sort((a, b) => b.matches_played - a.matches_played)
    .flatMap((r) => {
      const g = games.find((g) => g.stats.some((s) => s.player_id === r.player_id && s.is_win !== lost));
      if (!g) return [];
      const side = (won: boolean) => g.stats.filter((s) => s.is_win === won && s.player_id !== r.player_id).map((s) => [ref(s)]);
      const mates = side(!lost);
      return [[
        ref(playerOf(r)), `'s only ${lost ? 'loss' : 'win'} in ${r.matches_played} games came in Week ${g.weekNumber}, `,
        ...(mates.length > 0 ? ['alongside ', ...listed(mates), ' '] : []),
        lost ? 'to ' : 'over ', ...listed(side(lost)), ', ', matchLink(g.matchId, gameScore(g), g.map), '.',
      ]];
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
function partners({ duos }: H2HData, player: (id: number) => RecapPlayer, won: boolean): RecapText[][] {
  if (Math.max(0, ...duos.map((d) => d.gamesPlayed)) <= TEAMMATE_REPEATS) return [];
  return unbroken(duos, (d) => d.gamesPlayed, (d) => d.wins)
    .filter((d) => d.wins > 0 === won)
    .map((d) => [
      ...listed([[ref(player(d.playerA))], [ref(player(d.playerB))]]),
      ` played ${d.gamesPlayed} games as a pair and ${won ? 'won' : 'lost'} all of them.`,
    ]);
}

/** A player who lost every meeting with one opponent. */
function nemesis({ rivals }: H2HData, player: (id: number) => RecapPlayer): RecapText[][] {
  return unbroken(rivals, (r) => r.meetings, (r) => r.aWins).map((r) => {
    const [winner, loser] = r.aWins > 0 ? [r.playerA, r.playerB] : [r.playerB, r.playerA];
    return [ref(player(loser)), ' faced ', ref(player(winner)), ` ${r.meetings} times and lost every one.`];
  });
}

/** Finalists whose finish was outside the top places, lowest finish first. */
function deepRuns(standings: LeaderboardRowWithId[], rounds: GauntletRound[]): RecapText[][] {
  const final = rounds.find((r) => r.is_final_round);
  if (!final) return [];
  const finalists = aggregatePlayerRecords(final.matches);
  // The final's size is what a finish is measured against: outside it is an upset.
  return standings
    .map((r, i) => ({ r, finish: i + 1 }))
    .filter(({ r, finish }) => finalists.has(r.player_id) && finish > finalists.size)
    .sort((a, b) => b.finish - a.finish)
    .map(({ r, finish }) => {
      const run = finalists.get(r.player_id)!;
      return [ref(playerOf(r)), ` finished ${ordinal(finish)} in the regular season, at ${record(r)}, and still reached the final, going ${run.wins}-${run.losses} there.`];
    });
}

/** Every category with something to say, each holding its strongest lines. */
export function findSubplots({ standings, weeks, rounds }: SubplotInput): RecapSubplot[] {
  const games = playedGames(weeks);
  const stats = [...games.flatMap((g) => g.stats), ...rounds.flatMap((r) => r.matches.flatMap((m) => [...m.shirts_stats, ...m.skins_stats]))];
  const names = new Map(stats.map((s) => [s.player_id, { name: s.player_name, steam_avatar_url: null }]));
  const player = (id: number): RecapPlayer => ({ player_id: id, player_name: names.get(id)!.name });
  const h2h = computeH2H([...scheduleToH2HInput(weeks, null), ...gauntletRoundsToH2HInput(rounds, null)], names);
  const category = (title: string, subtitle: string, lines: RecapText[][]): RecapSubplot => ({ title, subtitle, lines });
  return [
    category('Redemption', 'The win that ended a long losing run', redemption(seasonGames(games, rounds))),
    category('Deep run', 'Reached the final from further down the table', deepRuns(standings, rounds)),
    category('Better than the record', 'High ADR, low finish', againstTheNumbers(standings, true)),
    category('Winning anyway', 'High finish, low ADR', againstTheNumbers(standings, false)),
    category('The one that got away', 'Lost only once', oneOffs(games, standings, true)),
    category('One to remember', 'Won only once', oneOffs(games, standings, false)),
    category('Unbeaten together', 'Never lost as teammates', partners(h2h, player, true)),
    category('Bad chemistry', 'Never won as teammates', partners(h2h, player, false)),
    category('Nemesis', 'Never beat them', nemesis(h2h, player)),
  ]
    .filter((s) => s.lines.length > 0)
    .map((s) => ({ ...s, lines: s.lines.slice(0, MAX_LINES) }));
}
