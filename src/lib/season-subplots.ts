// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords } from './group-scorecard';
import { computeH2H, gauntletRoundsToH2HInput, scheduleToH2HInput, type H2HData } from './h2h';
import { gameScore, listed, matchLink, playedGames, playerOf, ref, regularsOf, streaks, type PlayedGame } from './recap-shared';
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

/** Gauntlet wins by players who came through a long losing run, longest runs first. */
function redemption(games: PlayedGame[], rounds: GauntletRound[]): RecapText[][] {
  const slumps = streaks(games, false).filter((s) => s.length >= SLUMP).sort((a, b) => b.length - a.length);
  const wins = rounds.flatMap((r) => r.matches).flatMap((m) => {
    const score = parseScore(m.final_score!)!;
    const winners = [...m.shirts_stats, ...m.skins_stats].filter((s) => s.is_win);
    // Each winner's longest losing run, longest first.
    const runs = winners
      .flatMap((w) => slumps.find((s) => s.player.player_id === w.player_id) ?? [])
      .sort((a, b) => b.length - a.length);
    if (runs.length === 0) return [];
    return [{ runs, link: matchLink(m.id, gameScore(score), effectivePickedMap(m)) }];
  });
  const weight = (w: (typeof wins)[number]) => w.runs.reduce((sum, s) => sum + s.length, 0);
  const told = new Set<number>();
  return wins
    .sort((a, b) => weight(b) - weight(a))
    // A later line has to bring in someone new.
    .flatMap(({ runs, link }) => {
      if (runs.every((s) => told.has(s.player.player_id))) return [];
      for (const s of runs) told.add(s.player.player_id);
      return [[
        ...listed(runs.map((s) => [ref(s.player), ` lost ${s.length} straight (Wk ${s.from}–${s.to})`])),
        runs.length > 1 ? '. In the gauntlet they won together, ' : ', then won in the gauntlet, ',
        link,
        '.',
      ]];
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
    category('Redemption', 'A long losing run, then a gauntlet win', redemption(games, rounds)),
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
