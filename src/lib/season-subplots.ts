// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords, type PlayerRecord } from './group-scorecard';
import { toSentenceCase } from './maps';
import type { RecapPlayer, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { isPlayedScore, parseScore } from './util';

export interface SubplotLine {
  /** Who the line is about. */
  players: RecapPlayer[];
  text: RecapText[];
}

export interface RecapSubplot {
  title: string;
  /** What the title means, in a few words. */
  subtitle: string;
  /** Strongest first. */
  lines: SubplotLine[];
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

interface Game {
  matchId: number;
  /** The regular-season week; null for a gauntlet game. */
  week: number | null;
  score: string;
  map: string | null;
  winners: RecapPlayer[];
  losers: RecapPlayer[];
}

type Match = WeekWithMatches['matches'][number] | GauntletRound['matches'][number];

const playerOf = (p: RecapPlayer): RecapPlayer => ({ player_id: p.player_id, player_name: p.player_name });

function toGame(m: Match, week: number | null): Game[] {
  const score = isPlayedScore(m.final_score) ? parseScore(m.final_score) : null;
  if (!score) return [];
  const stats = [...m.shirts_stats, ...m.skins_stats];
  return [{
    matchId: m.id,
    week,
    score: `${Math.max(score.shirts, score.skins)}-${Math.min(score.shirts, score.skins)}`,
    map: effectivePickedMap(m),
    winners: stats.filter((s) => s.is_win).map(playerOf),
    losers: stats.filter((s) => !s.is_win).map(playerOf),
  }];
}

const has = (side: RecapPlayer[], id: number) => side.some((p) => p.player_id === id);
const played = (g: Game, id: number) => has(g.winners, id) || has(g.losers, id);

/** "Ana", "Ana and Bo". */
const names = (players: RecapPlayer[]): RecapText[] =>
  players.flatMap((p, i): RecapText[] => [...(i > 0 ? [' and '] : []), { player: p }]);

const link = (g: Game): RecapText => ({
  matchId: g.matchId,
  label: `${g.score}${g.map ? ` on ${toSentenceCase(g.map)}` : ''}`,
});

function ordinal(n: number): string {
  const tail = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${tail}`;
}

const record = (r: LeaderboardRowWithId) => `${r.matches_won}-${r.matches_lost}`;

/** Regulars whose finish and ADR rank sit at least a third of the field apart, widest gap first. */
function againstTheNumbers(standings: LeaderboardRowWithId[], better: boolean): SubplotLine[] {
  const busiest = Math.max(0, ...standings.map((r) => r.matches_played));
  const regulars = standings.filter((r) => r.matches_played > 0 && r.matches_played >= busiest / 2);
  const byAdr = [...regulars].sort((a, b) => b.overall_adr - a.overall_adr);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  return regulars
    .map((r, i) => ({ r, finish: i + 1, adrRank: byAdr.indexOf(r) + 1 }))
    .filter((p) => (better ? p.finish - p.adrRank : p.adrRank - p.finish) >= minGap)
    .sort((a, b) => Math.abs(b.finish - b.adrRank) - Math.abs(a.finish - a.adrRank))
    .map(({ r, finish, adrRank }) => {
      const player = playerOf(r);
      const adr = `the ${adrRank === 1 ? '' : `${ordinal(adrRank)}-`}best ADR (${r.overall_adr.toFixed(2)})`;
      return {
        players: [player],
        text: better
          ? [{ player }, ` had ${adr} and still finished ${ordinal(finish)}, at ${record(r)}.`]
          : [{ player }, ` finished ${ordinal(finish)}, at ${record(r)}, with only ${adr}.`],
      };
    });
}

/** The longest losing run over a player's own regular-season games. */
function worstRun(games: Game[], id: number): { length: number; from: number; to: number } {
  let worst = { length: 0, from: 0, to: 0 };
  let run = { length: 0, from: 0, to: 0 };
  for (const g of games.filter((g) => g.week !== null && played(g, id))) {
    if (has(g.winners, id)) run = { length: 0, from: 0, to: 0 };
    else run = { length: run.length + 1, from: run.length === 0 ? g.week! : run.from, to: g.week! };
    if (run.length > worst.length) worst = run;
  }
  return worst;
}

/** Gauntlet wins by players who came through a long losing run, longest runs first. */
function redemption(games: Game[]): SubplotLine[] {
  const told = new Set<number>();
  return games
    .filter((g) => g.week === null)
    .flatMap((g) => {
      const slumps = g.winners
        .map((player) => ({ player, run: worstRun(games, player.player_id) }))
        .filter((s) => s.run.length >= SLUMP)
        .sort((a, b) => b.run.length - a.run.length);
      if (slumps.length === 0) return [];
      const runs = slumps.flatMap(({ player, run }, i): RecapText[] => [
        ...(i > 0 ? [' and '] : []),
        { player },
        ` lost ${run.length} straight (Wk ${run.from}–${run.to})`,
      ]);
      const both = slumps.length > 1;
      return [{
        weight: slumps.reduce((sum, s) => sum + s.run.length, 0),
        line: {
          players: slumps.map((s) => s.player),
          text: [...runs, both ? '. In the gauntlet they won together, ' : ', then won in the gauntlet, ', link(g), '.'],
        },
      }];
    })
    .sort((a, b) => b.weight - a.weight)
    // A later line has to bring in someone new.
    .flatMap(({ line }) => {
      if (line.players.every((p) => told.has(p.player_id))) return [];
      for (const p of line.players) told.add(p.player_id);
      return [line];
    });
}

/** Players with exactly one regular-season loss (or one win), and the game it came in. */
function oneOffs(games: Game[], standings: LeaderboardRowWithId[], lost: boolean): SubplotLine[] {
  return standings
    .filter((r) => r.matches_played >= MIN_ONE_OFF_GAMES && (lost ? r.matches_lost : r.matches_won) === 1)
    .flatMap((r) => {
      const player = playerOf(r);
      const g = games.find((g) => g.week !== null && has(lost ? g.losers : g.winners, r.player_id));
      if (!g) return [];
      const [own, other] = lost ? [g.losers, g.winners] : [g.winners, g.losers];
      const mates = own.filter((p) => p.player_id !== r.player_id);
      return [{
        players: [player],
        text: [
          { player }, `'s only ${lost ? 'loss' : 'win'} in ${r.matches_played} games came in Week ${g.week}, `,
          ...(mates.length > 0 ? ['alongside ', ...names(mates), ' '] : []),
          lost ? 'to ' : 'over ', ...names(other), ', ', link(g), '.',
        ],
      }];
    });
}

/** Pairs of teammates (or opponents) where one record is unbroken, most games first, with the first
 *  player's record in them. The bar is more than half the most games any pair had that way, so it
 *  follows how often the season's length lets a pair meet. */
function pairs(games: Game[], opposed: boolean) {
  const found = new Map<string, { a: RecapPlayer; b: RecapPlayer; wins: number; games: number }>();
  for (const g of games) {
    for (const [side, other, won] of [[g.winners, g.losers, true], [g.losers, g.winners, false]] as const) {
      for (const a of side) {
        for (const b of opposed ? other : side) {
          // Each pair is counted once, from the lower id's side.
          if (a.player_id >= b.player_id) continue;
          const key = `${a.player_id}:${b.player_id}`;
          const pair = found.get(key) ?? { a, b, wins: 0, games: 0 };
          pair.games += 1;
          if (won) pair.wins += 1;
          found.set(key, pair);
        }
      }
    }
  }
  const most = Math.max(0, ...[...found.values()].map((p) => p.games));
  if (!opposed && most <= TEAMMATE_REPEATS) return [];
  const bar = Math.max(MIN_PAIR_GAMES, Math.floor(most / 2) + 1);
  return [...found.values()]
    .filter((p) => p.games >= bar && (p.wins === 0 || p.wins === p.games))
    .sort((x, y) => y.games - x.games);
}

/** Teammates who won (or lost) every game they played together. */
function partners(games: Game[], won: boolean): SubplotLine[] {
  return pairs(games, false)
    .filter((p) => p.wins > 0 === won)
    .map(({ a, b, games }) => ({
      players: [a, b],
      text: [...names([a, b]), ` played ${games} games as a pair and ${won ? 'won' : 'lost'} all of them.`],
    }));
}

/** A player who lost every meeting with one opponent. */
function nemesis(games: Game[]): SubplotLine[] {
  return pairs(games, true).map(({ a, b, wins, games }) => {
    const [winner, loser] = wins > 0 ? [a, b] : [b, a];
    return {
      players: [loser, winner],
      text: [{ player: loser }, ` faced `, { player: winner }, ` ${games} times and lost every one.`],
    };
  });
}

/** Finalists whose finish was outside the top places, lowest finish first. */
function deepRuns(standings: LeaderboardRowWithId[], rounds: GauntletRound[]): SubplotLine[] {
  const final = rounds.find((r) => r.is_final_round);
  if (!final) return [];
  const finalists = aggregatePlayerRecords(final.matches);
  const ranked = standings.filter((r) => r.matches_played > 0);
  // The final's size is what a finish is measured against: outside it is an upset.
  return ranked
    .map((r, i) => ({ r, finish: i + 1 }))
    .filter(({ r, finish }) => finalists.has(r.player_id) && finish > finalists.size)
    .sort((a, b) => b.finish - a.finish)
    .map(({ r, finish }) => {
      const player = playerOf(r);
      const run: PlayerRecord = finalists.get(r.player_id)!;
      return {
        players: [player],
        text: [{ player }, ` finished ${ordinal(finish)} in the regular season, at ${record(r)}, and still reached the final, going ${run.wins}-${run.losses} there.`],
      };
    });
}

/** Every category with something to say, each holding its strongest lines. */
export function findSubplots({ standings, weeks, rounds }: SubplotInput): RecapSubplot[] {
  const games = [
    ...[...weeks]
      .sort((a, b) => a.week_number - b.week_number)
      .flatMap((w) => [...w.matches].sort((a, b) => a.match_number - b.match_number).flatMap((m) => toGame(m, w.week_number))),
    ...rounds.flatMap((r) => r.matches.flatMap((m) => toGame(m, null))),
  ];
  const category = (title: string, subtitle: string, lines: SubplotLine[]): RecapSubplot => ({ title, subtitle, lines });
  return [
    category('Redemption', 'A long losing run, then a gauntlet win', redemption(games)),
    category('Deep run', 'Reached the final from further down the table', deepRuns(standings, rounds)),
    category('Better than the record', 'High ADR, low finish', againstTheNumbers(standings, true)),
    category('Winning anyway', 'High finish, low ADR', againstTheNumbers(standings, false)),
    category('The one that got away', 'Lost only once', oneOffs(games, standings, true)),
    category('One to remember', 'Won only once', oneOffs(games, standings, false)),
    category('Unbeaten together', 'Never lost as teammates', partners(games, true)),
    category('Bad chemistry', 'Never won as teammates', partners(games, false)),
    category('Nemesis', 'Never beat them', nemesis(games)),
  ]
    .filter((s) => s.lines.length > 0)
    .map((s) => ({ ...s, lines: s.lines.slice(0, MAX_LINES) }));
}
