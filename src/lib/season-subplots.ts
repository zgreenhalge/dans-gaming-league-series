// A season's subplots: the stories its standings and top stats don't tell. Pure, and written for the
// recap. Definitions: docs/calculations.md, "Season Subplots".

import { aggregatePlayerRecords, type PlayerRecord } from './group-scorecard';
import { toSentenceCase } from './maps';
import type { RecapPlayer, RecapText } from './season-recap';
import type { GauntletRound, WeekWithMatches } from './stage-types';
import type { LeaderboardRowWithId } from './types';
import { effectivePickedMap } from './veto';
import { isPlayedScore, parseScore } from './util';

export interface RecapSubplot {
  title: string;
  /** Who the subplot is about. */
  players: RecapPlayer[];
  text: RecapText[];
}

export interface SubplotInput {
  /** The canonically sorted regular-season standings. */
  standings: LeaderboardRowWithId[];
  weeks: WeekWithMatches[];
  rounds: GauntletRound[];
  /** Players the recap already makes much of; subplots about anyone else are picked first. */
  featured: number[];
}

const MAX_SUBPLOTS = 5;
/** A losing run this long is one worth coming back from. */
const SLUMP = 4;
/** Games a pair needs together, or against each other, before an unbroken record means something. */
const MIN_PAIR_GAMES = 3;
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
function againstTheNumbers(standings: LeaderboardRowWithId[]): RecapSubplot[] {
  const busiest = Math.max(0, ...standings.map((r) => r.matches_played));
  const regulars = standings.filter((r) => r.matches_played > 0 && r.matches_played >= busiest / 2);
  const byAdr = [...regulars].sort((a, b) => b.overall_adr - a.overall_adr);
  const minGap = Math.max(3, Math.ceil(regulars.length / 3));
  return regulars
    .map((r, i) => ({ r, finish: i + 1, adrRank: byAdr.indexOf(r) + 1 }))
    .filter((p) => Math.abs(p.finish - p.adrRank) >= minGap)
    .sort((a, b) => Math.abs(b.finish - b.adrRank) - Math.abs(a.finish - a.adrRank))
    .map(({ r, finish, adrRank }) => {
      const player = playerOf(r);
      const better = adrRank < finish;
      const adr = `the ${adrRank === 1 ? '' : `${ordinal(adrRank)}-`}best ADR (${r.overall_adr.toFixed(2)})`;
      return {
        title: better ? 'Better than the record' : 'Winning anyway',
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
function redemption(games: Game[]): RecapSubplot[] {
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
        subplot: {
          title: 'Redemption',
          players: slumps.map((s) => s.player),
          text: [...runs, both ? '. In the gauntlet they won together, ' : ', then won in the gauntlet, ', link(g), '.'],
        },
      }];
    })
    .sort((a, b) => b.weight - a.weight)
    .map((r) => r.subplot);
}

/** Players with exactly one regular-season loss, or exactly one win, and the game it came in. */
function oneOffs(games: Game[], standings: LeaderboardRowWithId[]): RecapSubplot[] {
  return standings
    .filter((r) => r.matches_played >= MIN_ONE_OFF_GAMES && (r.matches_lost === 1 || r.matches_won === 1))
    .flatMap((r) => {
      const player = playerOf(r);
      const lost = r.matches_lost === 1;
      const g = games.find((g) => g.week !== null && has(lost ? g.losers : g.winners, r.player_id));
      if (!g) return [];
      const [own, other] = lost ? [g.losers, g.winners] : [g.winners, g.losers];
      const mates = own.filter((p) => p.player_id !== r.player_id);
      return [{
        title: lost ? 'The one that got away' : 'One to remember',
        players: [player],
        text: [
          { player }, `'s only ${lost ? 'loss' : 'win'} in ${r.matches_played} games came in Week ${g.week}, `,
          ...(mates.length > 0 ? ['alongside ', ...names(mates), ' '] : []),
          lost ? 'to ' : 'over ', ...names(other), ', ', link(g), '.',
        ],
      }];
    });
}

/** Every pair of players who were teammates (or opponents) in some game, with the first one's record
 *  in those games. */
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
  return [...found.values()]
    .filter((p) => p.games >= MIN_PAIR_GAMES && (p.wins === 0 || p.wins === p.games))
    .sort((x, y) => y.games - x.games);
}

/** Teammates who won, or lost, every game they played together. */
function partners(games: Game[]): RecapSubplot[] {
  return pairs(games, false).map(({ a, b, wins, games }) => ({
    title: wins > 0 ? 'Unbeaten together' : 'Bad chemistry',
    players: [a, b],
    text: [...names([a, b]), ` played ${games} games as a pair and ${wins > 0 ? 'won' : 'lost'} all of them.`],
  }));
}

/** A player who lost every meeting with one opponent. */
function nemesis(games: Game[]): RecapSubplot[] {
  return pairs(games, true).map(({ a, b, wins, games }) => {
    const [winner, loser] = wins > 0 ? [a, b] : [b, a];
    return {
      title: 'Nemesis',
      players: [loser, winner],
      text: [{ player: loser }, ` faced `, { player: winner }, ` ${games} times and lost every one.`],
    };
  });
}

/** Players from the lower half of the standings who reached the final, and anyone from the upper half
 *  of it, lowest finish first. */
function deepRuns(standings: LeaderboardRowWithId[], rounds: GauntletRound[]): RecapSubplot[] {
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
        title: 'Deep run',
        players: [player],
        text: [{ player }, ` finished ${ordinal(finish)} in the regular season, at ${record(r)}, and still reached the final, going ${run.wins}-${run.losses} there.`],
      };
    });
}

/** At most one subplot of each kind and one per player, preferring players who aren't featured. */
export function findSubplots({ standings, weeks, rounds, featured }: SubplotInput): RecapSubplot[] {
  const games = [
    ...[...weeks]
      .sort((a, b) => a.week_number - b.week_number)
      .flatMap((w) => [...w.matches].sort((a, b) => a.match_number - b.match_number).flatMap((m) => toGame(m, w.week_number))),
    ...rounds.flatMap((r) => r.matches.flatMap((m) => toGame(m, null))),
  ];
  const kinds = [
    redemption(games),
    deepRuns(standings, rounds),
    againstTheNumbers(standings),
    oneOffs(games, standings),
    partners(games),
    nemesis(games),
  ];
  const featuredIds = new Set(featured);
  const about = new Set<number>();
  const picked: RecapSubplot[] = [];
  for (const candidates of kinds) {
    const free = candidates.filter((c) => c.players.every((p) => !about.has(p.player_id)));
    // Fewest featured players first; the sort is stable, so each kind's own order breaks ties.
    const featuredCount = (c: RecapSubplot) => c.players.filter((p) => featuredIds.has(p.player_id)).length;
    const [best] = [...free].sort((a, b) => featuredCount(a) - featuredCount(b));
    if (!best || picked.length === MAX_SUBPLOTS) continue;
    picked.push(best);
    for (const p of best.players) about.add(p.player_id);
  }
  return picked;
}
