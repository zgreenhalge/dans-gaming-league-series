/**
 * Pure, deterministic planner for a fixed-length regular season — the alternative to
 * `season-schedule.ts`'s round robin, whose length is set by the roster size (every pair partners
 * exactly once, so N players need N-1 or N weeks). Here the admin picks the length instead, and the
 * planner covers as much of the league as that length allows. Nothing here reads or writes the
 * database: it takes players with their EHOG state and returns a plan plus a scorecard, so the
 * Schedule Lab (`/tools/schedule-lab`) can generate and compare plans freely.
 *
 * Settings (`SeasonFormatSettings`):
 * - `weeks` — season length.
 * - `weekShape` — `'match'`: each player plays about one 2v2 match a week; `'group'`: each player
 *   is in about one group a week — four players playing two games back to back with two different
 *   team splits (the gauntlet's pod).
 * - `divisions` — how many divisions the roster is drafted into; matches stay inside a division.
 * - `draftBasis` / `draftOrder` — how divisions are drafted: players are valued (`draftValues()`)
 *   by EHOG, by a win-loss record the caller supplies (`FormatPlayer.record`, e.g. a past season's
 *   or a career one), or at random, then dealt into divisions (`draftDivisions()`) as a snake
 *   (1-2-2-1, even skill spread), straight (1-2-1-2) or tiered (top players together — skill
 *   divisions, sized by `tierSizes`), or searched into the split whose division averages are
 *   closest (`balanced`, `balanceDivisions()`).
 * - `halfwayShuffle` / `halfwayRedraft` — with more than one division and two or more weeks, the second half re-drafts
 *   the divisions. `'win-rate'` re-drafts by first-half win rate in the same order (with `tiered`,
 *   promotion and relegation); a plan is built before any game is played, so it simulates the
 *   first half — each game's winner drawn from its predicted win probability with the plan's seed
 *   (`simulateRecords()`); a real season uses actual results. `'new-pairings'` keeps the division
 *   sizes and searches for the split that puts the most first-half strangers together
 *   (`mostNewPairings()`).
 * - `ehogBalance` — steer team splits away from the most lopsided pairings (see
 *   `LOPSIDED_MARGIN`). EHOG only ever shapes who plays whom and which division a player starts
 *   in; standings stay Wins → RWR% → ADR (`canonicalSort()`).
 *
 * Every player plays the same number of matches or groups: the count nearest one a week that
 * every division can split into whole units of four (`unitsPerPlayer()`). When a division doesn't
 * divide by 4 the weeks then differ (`unitsPerWeek()`): a week with one fewer unit leaves the
 * leftover players a bye, and a week with one more seats a few players in a second match or group
 * — a doubleheader. Settings that can't keep that promise are refused with a reason by
 * `formatIssues()` rather than producing an uneven plan.
 *
 * Search: each (half, division) is a simulated-annealing search over which player fills which slot
 * of a fixed week template, and which of a game's three possible 2v2 splits is played. The cost
 * function, in order of weight: equal game counts, no exact rematch in a week, no repeat
 * teammates, every pair meets (as teammates or opponents), lopsided games (only beyond the margin),
 * piled-up repeat opponents. Shirts/skins sides are assigned afterwards by `optimizeSideBalance()`
 * (`season-schedule.ts`) — flipping sides never changes a game's win probability, so the EHOG term
 * and side balance never compete.
 */

import { predictWinProbability, type PlayerRating } from './ehog';
import { snakeGroups } from './gauntlet-bracket';
import { balanceCost, countAppearances, mulberry32, optimizeSideBalance, type MatchPlan } from './season-schedule';
import { allPairs, buildLedger, pairCoverage, pairsWithin, type LedgerSeed, type Pair } from './matchup-ledger';

export type WeekShape = 'match' | 'group';
/** What players are ranked by before they're dealt into divisions. */
export type DraftBasis = 'ehog' | 'win-rate' | 'random';
/** How players are dealt into divisions — see `draftDivisions()` and `balanceDivisions()`. */
export type DraftOrder = 'snake' | 'straight' | 'tiered' | 'balanced';
/** How the second half re-drafts divisions — see `halfwayShuffle`. */
export type HalfwayRedraft = 'win-rate' | 'new-pairings';

export interface SeasonFormatSettings {
  weeks: number;
  weekShape: WeekShape;
  divisions: number;
  draftBasis: DraftBasis;
  draftOrder: DraftOrder;
  /** `'tiered'` only: players per division, division 1 first; null splits the roster evenly. */
  tierSizes: number[] | null;
  halfwayShuffle: boolean;
  halfwayRedraft: HalfwayRedraft;
  ehogBalance: boolean;
  /** Search seed — the same players and settings with the same seed always produce the same plan. */
  seed: number;
}

export interface FormatRecord {
  wins: number;
  losses: number;
}

/** A player to plan for: their EHOG state (`PlayerRating`, as `getPlayerRatings()` returns it) plus
 *  the record a win-rate draft ranks by. */
export interface FormatPlayer extends PlayerRating {
  /** The record a `'win-rate'` draft ranks by; a player without one ranks at `UNKNOWN_WIN_RATE`. */
  record?: FormatRecord | null;
}

export const FORMAT_MIN_WEEKS = 1;
export const FORMAT_MAX_WEEKS = 16;
const FORMAT_MIN_PLAYERS = 4;
const FORMAT_MAX_PLAYERS = 24;
/** A division needs at least one full 2v2. */
export const FORMAT_MIN_DIVISION_SIZE = 4;
/** A game counts as lopsided when either side's predicted win probability is above 0.5 + this. */
export const LOPSIDED_MARGIN = 0.25;

/** True when a game's predicted win probability is outside the even range (`LOPSIDED_MARGIN`). */
export function isLopsided(winProb: number): boolean {
  return Math.abs(winProb - 0.5) > LOPSIDED_MARGIN;
}
/** Where a `'win-rate'` draft ranks a player with no record (a new player): the middle. */
const UNKNOWN_WIN_RATE = 0.5;

export interface FormatGame {
  /** 1-based group number within the division's week (`'group'` shape), else null. */
  group: number | null;
  shirts: [number, number];
  skins: [number, number];
  shirtsWinProb: number;
}

export interface FormatDivisionWeek {
  division: number; // 1-based
  games: FormatGame[];
  /** Division members with no game this week. */
  idlePlayerIds: number[];
}

export interface FormatWeek {
  week: number; // 1-based
  half: number; // 1-based
  divisions: FormatDivisionWeek[];
}

export interface FormatHalf {
  half: number;
  firstWeek: number;
  lastWeek: number;
  /** Player ids per division (index 0 = division 1), in draft order. */
  divisions: number[][];
  /** How this half's divisions were drafted: the season's draft basis, or (a reshuffled second
   *  half) the simulated first-half win rate or the most-new-pairings search. */
  draftedBy: DraftBasis | 'first-half-win-rate' | 'new-pairings';
  /** The records the ranking used, per player id — a `'win-rate'` draft's supplied records, or a
   *  reshuffled half's simulated first-half records; null otherwise. */
  records: Record<number, FormatRecord> | null;
}

export interface FormatScorecard {
  games: number;
  gamesPerPlayer: { min: number; max: number };
  /** Weeks where at least one player plays twice — a second match, or a second group in a group-week
   *  season — and weeks where at least one player has a bye. A week's usual load is one match or
   *  one group. */
  doubleheaderWeeks: number;
  byeWeeks: number;
  /** The most games any one player plays in a single week. */
  maxGamesInAWeek: number;
  distinctTeammates: { min: number; max: number; possible: number };
  pairs: number;
  pairsPartnered: number;
  pairsNeverMet: number;
  /** Players who never play with or against at least one other player in the league all season —
   *  counted over every pair, so a divisions season counts the players its divisions keep apart. */
  playersMissingSomeone: number;
  repeatTeammatePairs: number;
  lopsidedGames: number;
  maxSideImbalance: number;
}

export interface FormatPlan {
  settings: SeasonFormatSettings;
  halves: FormatHalf[];
  weeks: FormatWeek[];
  scorecard: FormatScorecard;
}

export type FormatResult = { ok: true; plan: FormatPlan } | { ok: false; issues: string[] };

// ---------------------------------------------------------------------------------------------
// Shapes: how many games a week holds and which slots play in each game

/** One week's games over slot indices 0..size-1; the search decides which player fills each slot.
 * `group` is the 1-based group number per game (`'group'` shape) or null (`'match'` shape). */
interface WeekTemplate {
  games: number[][];
  group: (number | null)[];
}

/** The three ways to split four players into two teams, as indices into a game's slot list. */
const SPLITS: [[number, number], [number, number]][] = [
  [[0, 1], [2, 3]],
  [[0, 2], [1, 3]],
  [[0, 3], [1, 2]],
];

/** What one unit of a week — a match or a group — holds, per week shape. */
export const WEEK_UNIT: Record<WeekShape, { games: number; noun: string }> = {
  match: { games: 1, noun: 'matches' },
  group: { games: 2, noun: 'groups' },
};

/** One week of a division: `units` groups of four slots, filled round-robin over the slots, so slots
 * at the start of the cycle get a second unit (a doubleheader) whenever the week holds more than
 * `size / 4` units, and slots at the end get none (a bye) when it holds fewer. When `size` divides
 * by 4, each pass after the first starts two slots further on, so a second unit never seats the
 * same four slots as a first one (which, in a group, would force a repeated matchup). A `'match'` unit is
 * one game; a `'group'` unit is two games over the same four slots (the search picks two different
 * team splits), played back to back. */
function weekTemplate(size: number, units: number, shape: WeekShape): WeekTemplate {
  const games: number[][] = [];
  const group: (number | null)[] = [];
  const passOffset = size % 4 === 0 ? 2 : 0;
  let next = 0;
  for (let u = 0; u < units; u++) {
    const unit: number[] = [];
    while (unit.length < 4) {
      unit.push((next + passOffset * Math.floor(next / size)) % size);
      next++;
    }
    for (let g = 0; g < WEEK_UNIT[shape].games; g++) {
      games.push([...unit]);
      group.push(shape === 'group' ? u + 1 : null);
    }
  }
  return { games, group };
}

/** Matches or groups per player in a half: the count nearest one per week (the higher one on a tie)
 * that every division can split into whole units of four (players × units must be a multiple of
 * 4). Shared across divisions so standings stay comparable league-wide. */
function unitsPerPlayer(divisionSizes: number[], weeks: number): number {
  const fits = (u: number) => u >= 1 && divisionSizes.every((s) => (s * u) % 4 === 0);
  for (let d = 0; ; d++) {
    if (fits(weeks + d)) return weeks + d;
    if (fits(weeks - d)) return weeks - d;
  }
}

/** Matches or groups per week for one division's half: the total spread as evenly as the weeks
 * allow, with the extra units placed evenly through the half rather than bunched at the start. */
function unitsPerWeek(size: number, weeks: number, perPlayer: number): number[] {
  const total = (size * perPlayer) / 4;
  const base = Math.floor(total / weeks);
  const extra = total % weeks;
  const counts = Array.from({ length: weeks }, () => base);
  for (let e = 0; e < extra; e++) counts[Math.floor(((e + 0.5) * weeks) / extra)]++;
  return counts;
}

function halfTemplates(size: number, weeks: number, shape: WeekShape, divisionSizes: number[]): { templates: WeekTemplate[]; gamesPerPlayer: number } {
  const perPlayer = unitsPerPlayer(divisionSizes, weeks);
  return {
    templates: unitsPerWeek(size, weeks, perPlayer).map((units) => weekTemplate(size, units, shape)),
    gamesPerPlayer: perPlayer * WEEK_UNIT[shape].games,
  };
}

/** Division sizes for `n` players in `k` divisions, as even as possible, earlier divisions taking
 * any extra player: a straight draft's sizes and a tiered draft's default. A snake deals the same
 * sizes in another order (later divisions take the extras), which is all the rest of the plan
 * needs — it treats sizes as a set, or reads them from the drafted divisions. */
export function divisionSizesFor(n: number, k: number): number[] {
  return Array.from({ length: k }, (_, d) => Math.floor(n / k) + (d < n % k ? 1 : 0));
}

/** The division sizes a plan uses: a tiered draft's `tierSizes` when set, otherwise even. */
function divisionSizes(n: number, settings: SeasonFormatSettings): number[] {
  if (settings.draftOrder === 'tiered' && settings.tierSizes) return settings.tierSizes;
  return divisionSizesFor(n, settings.divisions);
}

/** Week counts of each half: one half, or two when the divisions reshuffle at the halfway point. */
function halfLengths(settings: SeasonFormatSettings): number[] {
  if (!reshuffles(settings)) return [settings.weeks];
  return [Math.ceil(settings.weeks / 2), Math.floor(settings.weeks / 2)];
}

/** Whether a plan can re-draft its divisions at halfway: more than one division, and at least two
 * weeks to split into halves. */
export function canReshuffle(settings: Pick<SeasonFormatSettings, 'divisions' | 'weeks'>): boolean {
  return settings.divisions > 1 && settings.weeks >= 2;
}

/** Whether the divisions re-draft at halfway: asked for, and possible (`canReshuffle()`). */
export function reshuffles(settings: Pick<SeasonFormatSettings, 'halfwayShuffle' | 'divisions' | 'weeks'>): boolean {
  return settings.halfwayShuffle && canReshuffle(settings);
}

// ---------------------------------------------------------------------------------------------
// Feasibility

/** Reasons a player count and settings can't produce an even plan; empty when they can. */
export function formatIssues(playerCount: number, settings: SeasonFormatSettings): string[] {
  const issues: string[] = [];
  if (playerCount < FORMAT_MIN_PLAYERS) issues.push(`Pick at least ${FORMAT_MIN_PLAYERS} players.`);
  if (playerCount > FORMAT_MAX_PLAYERS) issues.push(`Pick at most ${FORMAT_MAX_PLAYERS} players.`);
  if (!Number.isInteger(settings.weeks) || settings.weeks < FORMAT_MIN_WEEKS || settings.weeks > FORMAT_MAX_WEEKS) {
    issues.push(`Weeks must be a whole number from ${FORMAT_MIN_WEEKS} to ${FORMAT_MAX_WEEKS}.`);
  }
  if (!Number.isInteger(settings.divisions) || settings.divisions < 1) issues.push('Divisions must be a whole number of at least 1.');
  if (issues.length > 0) return issues;

  if (settings.draftOrder === 'balanced' && settings.draftBasis === 'random' && settings.divisions > 1) {
    issues.push('A balanced draft evens out EHOG or win rate — pick one of those to draft by.');
    return issues;
  }
  if (settings.draftOrder === 'tiered' && settings.tierSizes) {
    const t = settings.tierSizes;
    if (t.length !== settings.divisions || t.some((v) => !Number.isInteger(v))) {
      issues.push(`Tier sizes need one whole number per division (${settings.divisions}).`);
      return issues;
    }
    const total = t.reduce((a, v) => a + v, 0);
    if (total !== playerCount) {
      issues.push(`Tier sizes add up to ${total}, but ${playerCount} players are picked.`);
      return issues;
    }
  }

  const sizes = divisionSizes(playerCount, settings);
  const smallest = Math.min(...sizes);
  if (smallest < FORMAT_MIN_DIVISION_SIZE) {
    issues.push(
      `${playerCount} players make a division of ${smallest} with ${settings.divisions} divisions — each needs at least ${FORMAT_MIN_DIVISION_SIZE} for a 2v2. At most ${Math.floor(playerCount / FORMAT_MIN_DIVISION_SIZE)} divisions fit.`,
    );
    return issues;
  }

  const unit = WEEK_UNIT[settings.weekShape].noun;
  for (const w of halfLengths(settings)) {
    const u = unitsPerPlayer(sizes, w);
    for (const s of sizes) {
      const busiest = Math.max(...unitsPerWeek(s, w, u));
      // A week of more than size / 2 units would put someone in three of them.
      if (busiest * 4 > s * 2) {
        issues.push(`A division of ${s} can't fit ${u} ${unit} each into ${w} weeks without someone in 3 ${unit} in a week.`);
        return issues;
      }
      // Four players have only three team splits, so two groups of the same four in one week (four
      // games) must repeat a matchup.
      if (settings.weekShape === 'group' && s === 4 && busiest > 1) {
        issues.push(`A division of 4 would need two groups in one week to fit ${u} groups into ${w} weeks, which repeats a matchup — 4 players only have 3 team splits.`);
        return issues;
      }
    }
  }
  return issues;
}

// ---------------------------------------------------------------------------------------------
// Divisions

/** Deals a ranking into divisions of `sizes`:
 * - `snake` — ranks 1..k go to divisions 1..k, ranks k+1..2k to k..1, and so on, so each division
 *   gets an even share of the top, middle and bottom.
 * - `straight` — ranks 1..k to divisions 1..k every round, so division 1 always picks first.
 * - `tiered` — the top players fill division 1, the next fill division 2, and so on (skill
 *   divisions).
 * Snake and straight deal sizes as even as possible (see `divisionSizesFor()`); `sizes` matters
 * for `tiered`. Each division lists its players in ranking order. */
export function draftDivisions(rankedIds: number[], sizes: number[], order: Exclude<DraftOrder, 'balanced'>): number[][] {
  const k = sizes.length;
  const divisions: number[][] = Array.from({ length: k }, () => []);
  if (order === 'tiered') {
    let next = 0;
    sizes.forEach((size, d) => {
      divisions[d] = rankedIds.slice(next, next + size);
      next += size;
    });
    return divisions;
  }
  if (order === 'snake') return snakeGroups(rankedIds, k);
  rankedIds.forEach((id, i) => divisions[i % k].push(id));
  return divisions;
}

/** Each player's draft value under `basis` (higher is better): EHOG, or win rate from `records` —
 * a player without one at `UNKNOWN_WIN_RATE`. Null for `random`, which has no value to rank by. */
function draftValues(players: FormatPlayer[], basis: DraftBasis, records: Map<number, FormatRecord>): Map<number, number> | null {
  if (basis === 'random') return null;
  if (basis === 'ehog') return new Map(players.map((p) => [p.playerId, p.ehogRating]));
  return new Map(
    players.map((p) => {
      const r = records.get(p.playerId);
      return [p.playerId, r && r.wins + r.losses > 0 ? r.wins / (r.wins + r.losses) : UNKNOWN_WIN_RATE];
    }),
  );
}

/** Player ids best first by `values`, EHOG breaking ties; shuffled (seeded) when there are none. */
function rankByValues(players: FormatPlayer[], values: Map<number, number> | null, rand: () => number): number[] {
  const ids = players.map((p) => p.playerId);
  if (!values) return shuffled(ids, rand);
  const ehog = new Map(players.map((p) => [p.playerId, p.ehogRating]));
  return ids.sort((a, b) => values.get(b)! - values.get(a)! || ehog.get(b)! - ehog.get(a)!);
}

/** Largest gap between two divisions' average `values`. */
function averageSpread(divisions: number[][], values: Map<number, number>): number {
  const averages = divisions.map((d) => d.reduce((sum, id) => sum + values.get(id)!, 0) / d.length);
  return Math.max(...averages) - Math.min(...averages);
}

const SWAP_RESTARTS = 8;

/** Hill-climbs `divisions` (sizes fixed) by swapping two players between divisions while `score`
 * rises, from the given split and from `SWAP_RESTARTS` seeded shuffles of it, and returns the best
 * split found. Each division lists its players in their original order. */
function improveBySwaps(divisions: number[][], score: (divs: number[][]) => number, rand: () => number): number[][] {
  const sizes = divisions.map((d) => d.length);
  const order = divisions.flat();
  const position = new Map(order.map((id, i) => [id, i]));
  const sortBack = (divs: number[][]) => divs.map((d) => [...d].sort((a, b) => position.get(a)! - position.get(b)!));

  let best: { divs: number[][]; score: number } | null = null;
  for (let restart = 0; restart <= SWAP_RESTARTS; restart++) {
    let divs: number[][];
    if (restart === 0) {
      divs = divisions.map((d) => [...d]);
    } else {
      const ids = shuffled(order, rand);
      let next = 0;
      divs = sizes.map((size) => ids.slice(next, (next += size)));
    }
    let current = score(divs);
    for (let improved = true; improved; ) {
      improved = false;
      for (let a = 0; a < divs.length; a++) {
        for (let b = a + 1; b < divs.length; b++) {
          for (let i = 0; i < divs[a].length; i++) {
            for (let j = 0; j < divs[b].length; j++) {
              [divs[a][i], divs[b][j]] = [divs[b][j], divs[a][i]];
              const next = score(divs);
              if (next > current + 1e-9) {
                current = next;
                improved = true;
              } else {
                [divs[a][i], divs[b][j]] = [divs[b][j], divs[a][i]];
              }
            }
          }
        }
      }
    }
    if (!best || current > best.score + 1e-9) best = { divs: divs.map((d) => [...d]), score: current };
  }
  return sortBack(best!.divs);
}

/** The even-sized split whose divisions' average `values` are closest, searched from a snake. */
function balanceDivisions(rankedIds: number[], k: number, values: Map<number, number>, rand: () => number): number[][] {
  const start = draftDivisions(rankedIds, divisionSizesFor(rankedIds.length, k), 'snake');
  return improveBySwaps(start, (divs) => -averageSpread(divs, values), rand);
}

/** The split (same division sizes as `current`) that puts the most pairs who have never met —
 * teammates or opponents, per `met` — in the same division, with the divisions' EHOG averages as
 * close as possible breaking ties. */
function mostNewPairings(current: number[][], met: (a: number, b: number) => boolean, ehog: Map<number, number>, rand: () => number): number[][] {
  const score = (divs: number[][]) => {
    let fresh = 0;
    for (const d of divs) for (let i = 0; i < d.length; i++) for (let j = i + 1; j < d.length; j++) if (!met(d[i], d[j])) fresh++;
    // EHOG averages span under 100, so the tiebreak never outweighs a single new pairing.
    return fresh - averageSpread(divs, ehog) / 1000;
  };
  return improveBySwaps(current, score, rand);
}

// ---------------------------------------------------------------------------------------------
// Search

const WEIGHT = {
  gameCount: 1000,
  rematch: 500,
  repeatTeammate: 40,
  unmet: 15,
  lopsided: 1, // × percentage points beyond LOPSIDED_MARGIN
  repeatOpponent: 2, // per meeting beyond the second
};
const RESTARTS = 3;

/** League-wide pair counts — accumulate across halves so the second half avoids first-half pairs. */
interface PairCounts {
  mates: Int16Array;
  opps: Int16Array;
}

interface HalfSearchInput {
  members: number[]; // league indices of the division's players
  templates: WeekTemplate[];
  gamesPerPlayer: number;
  history: PairCounts;
  /** Games each player (by league index) already has from before the plan. */
  priorGames: Int16Array;
}

interface HalfSearchResult {
  /** Per week: slot → league index. */
  slots: number[][];
  /** Per week: split index per game. */
  splits: number[][];
}

/** One number per matchup — both teams, independent of team order and seat order. */
function matchupKey(a: number, b: number, c: number, d: number, n: number): number {
  const t1 = pairIndex(a, b, n);
  const t2 = pairIndex(c, d, n);
  return t1 < t2 ? t1 * n * n + t2 : t2 * n * n + t1;
}

type WinProb = (a: number, b: number, c: number, d: number) => number;

/** `predictWinProbability()` by league index — the probability team (a, b) beats team (c, d) —
 * memoized once per matchup, whichever team or seat order asks for it. */
function memoWinProb(players: PlayerRating[]): WinProb {
  const n = players.length;
  const cache = new Map<number, number>();
  return (a, b, c, d) => {
    const key = matchupKey(a, b, c, d, n);
    let p = cache.get(key);
    if (p === undefined) {
      p = predictWinProbability([players[a], players[b]], [players[c], players[d]]);
      cache.set(key, pairIndex(a, b, n) < pairIndex(c, d, n) ? p : 1 - p);
      return p;
    }
    return pairIndex(a, b, n) < pairIndex(c, d, n) ? p : 1 - p;
  };
}

function searchHalf(
  input: HalfSearchInput,
  n: number,
  winProb: WinProb,
  ehogBalance: boolean,
  rand: () => number,
  effort: number,
): HalfSearchResult {
  const { members, templates, gamesPerPlayer, history, priorGames } = input;
  // A player's target game count: `gamesPerPlayer`, moved by how far their earlier games sit from
  // the division's average, so those who already played more play less. With no earlier games it is
  // `gamesPerPlayer` for everyone.
  const priorMean = members.reduce((sum, m) => sum + priorGames[m], 0) / members.length;
  const target = new Float64Array(n);
  for (const m of members) target[m] = gamesPerPlayer + priorMean - priorGames[m];
  const size = members.length;
  const weeks = templates.length;
  const iterations = Math.max(1, Math.round(effort * (10000 + 900 * size * weeks)));
  // Per week: the games each slot plays in, so a move only rescores the games it actually touches.
  const slotGames = templates.map((t) => Array.from({ length: size }, (_, slot) => t.games.flatMap((g, gi) => (g.includes(slot) ? [gi] : []))));

  let best: { cost: number; result: HalfSearchResult } | null = null;
  for (let restart = 0; restart < RESTARTS; restart++) {
    const mates = Int16Array.from(history.mates);
    const opps = Int16Array.from(history.opps);
    const games = new Int16Array(n);
    const slots = templates.map(() => shuffled(members, rand));
    const splits = templates.map((t) => t.games.map(() => Math.floor(rand() * 3)));

    const pairTerm = (i: number) => {
      const m = mates[i];
      const o = opps[i];
      return (m > 1 ? WEIGHT.repeatTeammate * (m - 1) : 0) + (o > 2 ? WEIGHT.repeatOpponent * (o - 2) : 0) + (m + o === 0 ? WEIGHT.unmet : 0);
    };
    /** Adds `s` to a pair's teammate (`mates`) or opponent (`opps`) count; returns the cost change. */
    const bump = (counts: Int16Array, a: number, b: number, s: number) => {
      const i = a * n + b;
      const before = pairTerm(i);
      counts[i] += s;
      counts[b * n + a] += s;
      return pairTerm(i) - before;
    };
    const bumpGames = (p: number, s: number) => {
      const before = Math.abs(games[p] - target[p]);
      games[p] += s;
      return WEIGHT.gameCount * (Math.abs(games[p] - target[p]) - before);
    };
    /** Game `g` of week `w`'s players under its current split, team (0, 1) against team (2, 3) —
     * written into one reused array, since this runs several times per move. */
    const seated = [0, 0, 0, 0];
    const seat = (w: number, g: number) => {
      const week = slots[w];
      const slot = templates[w].games[g];
      const split = SPLITS[splits[w][g]];
      seated[0] = week[slot[split[0][0]]];
      seated[1] = week[slot[split[0][1]]];
      seated[2] = week[slot[split[1][0]]];
      seated[3] = week[slot[split[1][1]]];
    };
    /** Adds (s = 1) or removes (s = -1) one game's contribution; returns the cost change. */
    const applyGame = (w: number, g: number, s: number) => {
      seat(w, g);
      const a = seated[0], b = seated[1], c = seated[2], d = seated[3];
      let delta = bump(mates, a, b, s) + bump(mates, c, d, s);
      delta += bump(opps, a, c, s) + bump(opps, a, d, s) + bump(opps, b, c, s) + bump(opps, b, d, s);
      delta += bumpGames(a, s) + bumpGames(b, s) + bumpGames(c, s) + bumpGames(d, s);
      if (ehogBalance) {
        const excess = Math.abs(winProb(a, b, c, d) - 0.5) - LOPSIDED_MARGIN;
        if (excess > 0) delta += s * WEIGHT.lopsided * excess * 100;
      }
      return delta;
    };
    const count = (counts: Int16Array, a: number, b: number, s: number) => {
      counts[a * n + b] += s;
      counts[b * n + a] += s;
    };
    /** Exactly `applyGame()`'s count changes, without scoring them — for undoing a rejected move,
     * whose cost change is already known. A count `applyGame()` changes must change here too. */
    const countGame = (w: number, g: number, s: number) => {
      seat(w, g);
      const a = seated[0], b = seated[1], c = seated[2], d = seated[3];
      count(mates, a, b, s);
      count(mates, c, d, s);
      count(opps, a, c, s);
      count(opps, a, d, s);
      count(opps, b, c, s);
      count(opps, b, d, s);
      games[a] += s;
      games[b] += s;
      games[c] += s;
      games[d] += s;
    };
    const gameKey = (w: number, g: number) => {
      seat(w, g);
      return matchupKey(seated[0], seated[1], seated[2], seated[3], n);
    };
    /** Exact rematches in week `w` — the same two teams twice: a group's two games, or two
     * matches or groups that seat the same four players in a doubleheader week. A week holds at
     * most a dozen or so games per division, so comparing all of them is cheap. */
    const rematches = (w: number) => {
      const keys = templates[w].games.map((_, g) => gameKey(w, g));
      let count = 0;
      for (let x = 0; x < keys.length; x++) for (let y = x + 1; y < keys.length; y++) if (keys[x] === keys[y]) count++;
      return WEIGHT.rematch * count;
    };

    // Each week's current `rematches()`. A week's slots hold distinct players (a permutation of the
    // division), so swapping two slots' players only relabels them: whether two games seat the same
    // two teams depends on the slots and splits alone. Only a split move recomputes it.
    const weekRematches: number[] = [];
    let cost = 0;
    for (let i = 0; i < size; i++) {
      cost += WEIGHT.gameCount * Math.abs(target[members[i]]);
      for (let j = i + 1; j < size; j++) cost += pairTerm(members[i] * n + members[j]);
    }
    for (let w = 0; w < weeks; w++) {
      const all = templates[w].games.map((_, gi) => gi);
      for (const g of all) cost += applyGame(w, g, 1);
      weekRematches[w] = rematches(w);
      cost += weekRematches[w];
    }

    // Cools geometrically from 20 to 0.01 over the run.
    const cooling = Math.pow(0.0005, 1 / iterations);
    let temperature = 20;
    for (let it = 0; it < iterations; it++, temperature *= cooling) {
      const w = Math.floor(rand() * weeks);
      const t = templates[w];
      // A division with fewer units than weeks has weeks with no games: nothing there to move.
      if (t.games.length === 0) continue;

      // A move either swaps two slots' players within the week, or switches one game to one of its
      // other two team splits. Plain variables rather than move/undo closures: this loop runs a few
      // hundred thousand times per plan.
      const isSwap = rand() < 0.7;
      let x = 0;
      let y = 0;
      let g0 = 0;
      let oldSplit = 0;
      let newSplit = 0;
      let touched: number[];
      if (isSwap) {
        x = Math.floor(rand() * size);
        y = Math.floor(rand() * size);
        if (x === y) continue;
        const gx = slotGames[w][x];
        const gy = slotGames[w][y];
        touched = mergeUnique(gx, gy);
        if (touched.length === 0) continue;
      } else {
        g0 = Math.floor(rand() * t.games.length);
        oldSplit = splits[w][g0];
        newSplit = (oldSplit + 1 + Math.floor(rand() * 2)) % 3;
        touched = [g0];
      }

      let delta = -weekRematches[w];
      for (const g of touched) delta += applyGame(w, g, -1);
      if (isSwap) swap(slots[w], x, y);
      else splits[w][g0] = newSplit;
      for (const g of touched) delta += applyGame(w, g, 1);
      const rematchesAfter = isSwap ? weekRematches[w] : rematches(w);
      delta += rematchesAfter;

      if (delta <= 0 || rand() < Math.exp(-delta / temperature)) {
        cost += delta;
        weekRematches[w] = rematchesAfter;
      } else {
        for (const g of touched) countGame(w, g, -1);
        if (isSwap) swap(slots[w], x, y);
        else splits[w][g0] = oldSplit;
        for (const g of touched) countGame(w, g, 1);
      }
    }

    if (!best || cost < best.cost) {
      best = { cost, result: { slots: slots.map((s) => [...s]), splits: splits.map((s) => [...s]) } };
    }
  }
  return best!.result;
}

/** `a` and `b` merged, without duplicates (both are short, ascending game-index lists). */
function mergeUnique(a: number[], b: number[]): number[] {
  const out = [...a];
  for (const v of b) if (!out.includes(v)) out.push(v);
  return out;
}

/** A unique number for an unordered pair of league indices. */
function pairIndex(a: number, b: number, n: number): number {
  return a < b ? a * n + b : b * n + a;
}

function swap(arr: number[], i: number, j: number): void {
  const tmp = arr[i];
  arr[i] = arr[j];
  arr[j] = tmp;
}

/** A shuffled copy of `items` (Fisher–Yates) drawn from `rand`. */
export function shuffled(items: number[], rand: () => number): number[] {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) swap(a, i, Math.floor(rand() * (i + 1)));
  return a;
}

// ---------------------------------------------------------------------------------------------
// Plan assembly

/** Counts a played game — team (a, b) against team (c, d), by league index — into `counts`. */
function recordGame(counts: PairCounts, n: number, a: number, b: number, c: number, d: number): void {
  const add = (arr: Int16Array, x: number, y: number) => {
    arr[x * n + y]++;
    arr[y * n + x]++;
  };
  add(counts.mates, a, b);
  add(counts.mates, c, d);
  for (const x of [a, b]) for (const y of [c, d]) add(counts.opps, x, y);
}

/** A simulated record per player over `games`: each game's winner is drawn from its predicted
 * win probability. Stands in for real first-half results when a plan reshuffles at the halfway
 * point before any game has been played. */
function simulateRecords(games: FormatGame[], rand: () => number): Map<number, FormatRecord> {
  const records = new Map<number, FormatRecord>();
  const add = (id: number, won: boolean) => {
    const r = records.get(id) ?? { wins: 0, losses: 0 };
    if (won) r.wins++;
    else r.losses++;
    records.set(id, r);
  };
  for (const g of games) {
    const shirtsWon = rand() < g.shirtsWinProb;
    for (const id of g.shirts) add(id, shirtsWon);
    for (const id of g.skins) add(id, !shirtsWon);
  }
  return records;
}

/** The weeks of a season already played, which a plan continues from instead of searching them. */
export interface PlayedHalf {
  /** The played weeks in order; their games are the history the rest of the plan builds on. */
  weeks: FormatWeek[];
  /** Player ids per division of the played weeks, division 1 first. */
  divisions: number[][];
  /** Each player's real record over the played weeks, which a reshuffle ranks by. */
  records: Map<number, FormatRecord>;
}

export interface FormatBuildOptions {
  /** Scales the annealing search length: a finite number above 0 (1 = the full search, the default;
   *  0.01 = a hundredth of the moves), else `buildFormatPlan()` throws a `RangeError`. A lower effort
   *  keeps the structural guarantees (seating, divisions, week counts) but is optimized less, so
   *  soft goals such as equal game counts can be missed; it suits tests that sweep many settings,
   *  never a real build. */
  effort?: number;
  /** History the plan starts from (`LedgerSeed`): a `sideBalance` makes Shirts/Skins labels even out
   *  each player's career balance, not just the plan's own, and earlier `matches` steer pairings,
   *  game counts and sides away from what they already did. Omitted, every player starts fresh. */
  seed?: LedgerSeed;
  /** Weeks already played: the plan keeps them as its first half and plans only the weeks after
   *  them, drafting a reshuffled second half from their real records instead of simulated ones. */
  played?: PlayedHalf;
}

/** Builds a plan for `players` under `settings`, or the reasons it can't. */
export function buildFormatPlan(players: FormatPlayer[], settings: SeasonFormatSettings, options: FormatBuildOptions = {}): FormatResult {
  const effort = options.effort ?? 1;
  if (!Number.isFinite(effort) || effort <= 0) throw new RangeError(`effort must be a finite number above 0, got ${effort}`);
  const issues = formatIssues(players.length, settings);
  const played = options.played;
  if (played && (played.weeks.length < 1 || played.weeks.length >= settings.weeks)) {
    issues.push(`Played weeks must be from 1 to ${settings.weeks - 1}.`);
  }
  if (issues.length > 0) return { ok: false, issues };

  const n = players.length;
  const winProb = memoWinProb(players);
  const indexById = new Map(players.map((p, i) => [p.playerId, i]));
  const rand = mulberry32(settings.seed * 104729 + n);
  const history: PairCounts = { mates: new Int16Array(n * n), opps: new Int16Array(n * n) };
  const sizes = divisionSizes(n, settings);
  const priorGames = new Int16Array(n);
  const earlier = options.seed?.matches;
  if (earlier) {
    for (const m of earlier) {
      const [a, b, c, d] = [...m.shirts, ...m.skins].map((id) => indexById.get(id));
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      recordGame(history, n, a, b, c, d);
      for (const p of [a, b, c, d]) priorGames[p]++;
    }
  }

  const halves: FormatHalf[] = [];
  const weeks: FormatWeek[] = [];
  let firstWeek = 1;
  for (const [h, halfWeeks] of (played ? [played.weeks.length, settings.weeks - played.weeks.length] : halfLengths(settings)).entries()) {
    let draftedBy: FormatHalf['draftedBy'];
    let records: Map<number, FormatRecord> | null = null;
    let divisions: number[][];
    if (h === 0 && played) {
      halves.push({ half: 1, firstWeek: 1, lastWeek: halfWeeks, divisions: played.divisions, draftedBy: settings.draftBasis, records: null });
      for (const week of played.weeks) {
        weeks.push(week);
        for (const game of week.divisions.flatMap((d) => d.games)) {
          const [a, b, c, d] = [...game.shirts, ...game.skins].map((id) => indexById.get(id)!);
          recordGame(history, n, a, b, c, d);
        }
      }
      firstWeek += halfWeeks;
      continue;
    } else if (h === 1 && played && !reshuffles(settings)) {
      draftedBy = halves[0].draftedBy;
      divisions = halves[0].divisions;
    } else if (h === 1 && settings.halfwayRedraft === 'new-pairings') {
      draftedBy = 'new-pairings';
      const met = (a: number, b: number) => {
        const i = indexById.get(a)! * n + indexById.get(b)!;
        return history.mates[i] + history.opps[i] > 0;
      };
      divisions = mostNewPairings(halves[0].divisions, met, new Map(players.map((p) => [p.playerId, p.ehogRating])), rand);
    } else {
      let basis: DraftBasis;
      if (h === 0) {
        draftedBy = basis = settings.draftBasis;
        if (basis === 'win-rate') records = new Map(players.flatMap((p) => (p.record ? [[p.playerId, p.record] as const] : [])));
      } else {
        // The halfway re-draft values players by first-half win rate (the played weeks' real records,
        // else simulated — see simulateRecords()), in the season's draft order.
        draftedBy = 'first-half-win-rate';
        basis = 'win-rate';
        records = played ? played.records : simulateRecords(weeks.flatMap((w) => w.divisions.flatMap((d) => d.games)), rand);
      }
      const values = draftValues(players, basis, records ?? new Map());
      const ranked = rankByValues(players, values, rand);
      divisions =
        settings.draftOrder === 'balanced' && values
          ? balanceDivisions(ranked, settings.divisions, values, rand)
          : draftDivisions(ranked, sizes, settings.draftOrder === 'balanced' ? 'snake' : settings.draftOrder);
    }
    halves.push({
      half: h + 1,
      firstWeek,
      lastWeek: firstWeek + halfWeeks - 1,
      divisions,
      draftedBy,
      records: records ? Object.fromEntries(records) : null,
    });

    const halfWeeksOut: FormatWeek[] = Array.from({ length: halfWeeks }, (_, i) => ({ week: firstWeek + i, half: h + 1, divisions: [] }));
    divisions.forEach((divisionIds, d) => {
      const members = divisionIds.map((id) => indexById.get(id)!);
      const { templates, gamesPerPlayer } = halfTemplates(members.length, halfWeeks, settings.weekShape, sizes);
      const result = searchHalf({ members, templates, gamesPerPlayer, history, priorGames }, n, winProb, settings.ehogBalance, rand, effort);

      templates.forEach((t, w) => {
        const playing = new Set<number>();
        const games: FormatGame[] = t.games.map((slot, g) => {
          const [[a, b], [c, d2]] = SPLITS[result.splits[w][g]];
          const [pa, pb, pc, pd] = [slot[a], slot[b], slot[c], slot[d2]].map((s) => result.slots[w][s]);
          for (const p of [pa, pb, pc, pd]) playing.add(p);
          recordGame(history, n, pa, pb, pc, pd);
          return {
            group: t.group[g],
            shirts: [players[pa].playerId, players[pb].playerId],
            skins: [players[pc].playerId, players[pd].playerId],
            shirtsWinProb: winProb(pa, pb, pc, pd),
          };
        });
        halfWeeksOut[w].divisions.push({
          division: d + 1,
          games,
          idlePlayerIds: members.filter((m) => !playing.has(m)).map((m) => players[m].playerId),
        });
      });
    });
    weeks.push(...halfWeeksOut);
    firstWeek += halfWeeks;
  }

  // Sides start from the seed's side balance plus what the earlier matches already did.
  const startBalance = new Map(options.seed?.sideBalance);
  if (earlier) for (const [id, balance] of buildLedger(earlier).sideBalance) startBalance.set(id, (startBalance.get(id) ?? 0) + balance);
  assignSides(weeks, rand, startBalance);
  return { ok: true, plan: { settings, halves, weeks, scorecard: scoreFormatPlan(players.map((p) => p.playerId), halves, weeks, settings.weekShape) } };
}

/** Labels each game's teams shirts/skins with `optimizeSideBalance()`, the search the round-robin
 * generator uses, starting from `initialBalance`. Flipping a game's sides inverts its stored win
 * probability along with it. */
function assignSides(weeks: FormatWeek[], rand: () => number, initialBalance: Map<number, number>): void {
  const games = weeks.flatMap((w) => w.divisions.flatMap((d) => d.games));
  const plans: MatchPlan[] = games.map((g) => ({ shirts: g.shirts, skins: g.skins }));
  optimizeSideBalance(plans, initialBalance, rand);
  plans.forEach((m, i) => {
    const g = games[i];
    if (m.shirts !== g.shirts) {
      g.shirtsWinProb = 1 - g.shirtsWinProb;
      g.shirts = m.shirts;
      g.skins = m.skins;
    }
  });
}

/** Every pair of players who share a division in at least one half: the only pairs a plan can make
 * teammates or opponents. `mates` counts each player's distinct reachable division-mates. */
function reachablePairs(halves: FormatHalf[]): { pairs: Pair[]; mates: Map<number, number> } {
  const pairs = pairsWithin(halves.flatMap((half) => half.divisions));
  const mates = new Map<number, number>();
  for (const [a, b] of pairs) {
    mates.set(a, (mates.get(a) ?? 0) + 1);
    mates.set(b, (mates.get(b) ?? 0) + 1);
  }
  return { pairs, mates };
}

/** The comparison numbers for a plan — what the Schedule Lab shows side by side. `pairs` and
 * `distinctTeammates.possible` count only reachable pairs (see `reachablePairs()`), so plans with
 * different division counts are measured against what each can actually achieve. */
function scoreFormatPlan(playerIds: number[], halves: FormatHalf[], weeks: FormatWeek[], shape: WeekShape): FormatScorecard {
  const { pairs: reachable, mates: reachableMates } = reachablePairs(halves);
  const games = weeks.flatMap((w) => w.divisions.flatMap((d) => d.games));
  const ledger = buildLedger(games, { players: playerIds });
  const { appearances, teammateCounts, distinctTeammates, sideBalance } = ledger;

  let doubleheaderWeeks = 0;
  let byeWeeks = 0;
  let maxGamesInAWeek = 0;
  for (const w of weeks) {
    const thisWeek = countAppearances(w.divisions.flatMap((d) => d.games), new Map(playerIds.map((id) => [id, 0])));
    const counts = [...thisWeek.values()];
    if (counts.some((c) => c > WEEK_UNIT[shape].games)) doubleheaderWeeks++;
    if (counts.some((c) => c < WEEK_UNIT[shape].games)) byeWeeks++;
    maxGamesInAWeek = Math.max(maxGamesInAWeek, ...counts);
  }

  const reachableCoverage = pairCoverage(ledger, reachable);
  // Unlike the pair totals, "missing someone" is league-wide: it counts a player kept apart from
  // someone by the divisions, not only by the schedule.
  const missingSomeone = new Set(pairCoverage(ledger, allPairs(playerIds)).neverMet.flat());
  const counts = [...appearances.values()];
  const distinct = playerIds.map((id) => distinctTeammates.get(id)!);
  return {
    games: games.length,
    gamesPerPlayer: { min: Math.min(...counts), max: Math.max(...counts) },
    doubleheaderWeeks,
    byeWeeks,
    maxGamesInAWeek,
    distinctTeammates: { min: Math.min(...distinct), max: Math.max(...distinct), possible: Math.max(0, ...reachableMates.values()) },
    pairs: reachable.length,
    pairsPartnered: reachable.length - reachableCoverage.unpartnered.length,
    pairsNeverMet: reachableCoverage.neverMet.length,
    playersMissingSomeone: missingSomeone.size,
    repeatTeammatePairs: [...teammateCounts.values()].filter((c) => c > 1).length,
    lopsidedGames: games.filter((g) => isLopsided(g.shirtsWinProb)).length,
    maxSideImbalance: balanceCost(sideBalance).worst,
  };
}
