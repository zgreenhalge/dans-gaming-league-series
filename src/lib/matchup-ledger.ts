/**
 * The matchmaking engines' shared vocabulary for matches already made: one 2v2 match (`MatchPlan`),
 * a pair's key, appearance and side tallies, and the ledger built from them. The round robin
 * (`season-schedule.ts`), the format planner (`season-format.ts`), the scrim picker
 * (`scrim-matchmaking.ts`) and the draft validators (`season-schedule-validation.ts`) all count
 * through these, so each rule has one definition.
 */

/** One 2v2 match, by player id (or seed). */
export interface MatchPlan {
  shirts: [number, number];
  skins: [number, number];
}

/** One key per unordered pair, whichever order the two are given in. */
export function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

/** The teammate and opponent pairs a list of matches covers, by `pairKey()`. */
export function collectCoveragePairs(matches: readonly MatchPlan[]): { teammatePairs: Set<string>; opponentPairs: Set<string> } {
  const teammatePairs = new Set<string>();
  const opponentPairs = new Set<string>();
  for (const m of matches) {
    teammatePairs.add(pairKey(m.shirts[0], m.shirts[1]));
    teammatePairs.add(pairKey(m.skins[0], m.skins[1]));
    for (const p of m.shirts) for (const q of m.skins) opponentPairs.add(pairKey(p, q));
  }
  return { teammatePairs, opponentPairs };
}

/** A count of 0 for each of `ids` — the starting tally that makes a player with nothing yet read 0
 * rather than absent. */
export function zeroCounts(ids: readonly number[]): Map<number, number> {
  return new Map(ids.map((id) => [id, 0]));
}

/** How many of `matches` each player (or seed) appears in — the one definition of an appearance,
 * shared by the schedule generator, the format scorecard, the draft validators and scrim
 * matchmaking. `into` seeds the tally (zeros for everyone expected, so a player with no match still
 * reads 0) and is the map returned; players not in it are added as they appear. */
export function countAppearances(matches: readonly MatchPlan[], into: Map<number, number> = new Map()): Map<number, number> {
  for (const m of matches) {
    for (const id of [...m.shirts, ...m.skins]) into.set(id, (into.get(id) ?? 0) + 1);
  }
  return into;
}

/** Counts `m` into `balance`: +1 for each Shirts player and -1 for each Skins player. The one
 * definition of side balance, behind the ledger, the greedy pick and the season-wide search. */
export function tallySides(m: MatchPlan, balance: Map<number, number>): void {
  for (const id of m.shirts) balance.set(id, (balance.get(id) ?? 0) + 1);
  for (const id of m.skins) balance.set(id, (balance.get(id) ?? 0) - 1);
}

/** The probability that `to`'s shirts side wins, given `p` is the probability that `from`'s shirts
 * side wins and `to` is `from` with its sides kept or flipped. */
export function sidedWinProb(p: number, from: MatchPlan, to: MatchPlan): number {
  return from.shirts.includes(to.shirts[0]) ? p : 1 - p;
}

/** History carried in from outside the matches being planned — what a season's real matches so far
 * (or earlier seasons, or a scrim night's earlier matches) already did to each player. The round
 * robin reads `sideBalance` and `shortCounts`; the format planner reads `sideBalance` and `matches`.
 * An omitted part, or a player missing from it, counts as nothing. */
export interface LedgerSeed {
  /** Matches already made, oldest first. The planner starts from them: it avoids repeating their
   *  teammate and opponent pairs, evens out play counts so those who played more play less, and
   *  balances sides against them. Players outside the plan are ignored. */
  matches?: readonly MatchPlan[];
  /** Shirts matches minus Skins matches per player over their career (`getSideBalance()`). */
  sideBalance?: Map<number, number>;
  /** Past regular seasons each player spent on the short match count (`getShortCountHistory()`). */
  shortCounts?: Map<number, number>;
}

/** Everything the matchmaking engines ask about matches already made: who has played how often and
 * how recently, which pairs have been teammates (and how many times) or opponents, and how far each
 * player leans to the Shirts or Skins side. One definition of each, read by the scrim picker and the
 * format scorecard alike. */
export interface MatchupLedger {
  /** Matches each player is in. */
  appearances: Map<number, number>;
  /** Index (in the order given) of each player's latest match; a player with none is absent. */
  lastPlayed: Map<number, number>;
  /** Times each pair has been teammates, by `pairKey()`; a pair that never teamed is absent. */
  teammateCounts: Map<string, number>;
  /** How many different players each player has teamed with. */
  distinctTeammates: Map<number, number>;
  /** `pairKey()`s of pairs that have been opponents. */
  opponentPairs: Set<string>;
  /** Shirts matches minus Skins matches per player. */
  sideBalance: Map<number, number>;
}

/** The ledger of `matches`, oldest first. `players` lists everyone expected, so a player with no
 * match still reads 0 appearances, an even side balance and no teammates; without it, only players
 * who appear are present. */
export function buildLedger(matches: readonly MatchPlan[], options: { players?: number[] } = {}): MatchupLedger {
  const seed = () => zeroCounts(options.players ?? []);
  const appearances = countAppearances(matches, seed());
  const sideBalance = seed();
  const distinctTeammates = seed();
  const teammateCounts = new Map<string, number>();
  const lastPlayed = new Map<number, number>();
  const bump = (counts: Map<number, number>, id: number) => counts.set(id, (counts.get(id) ?? 0) + 1);

  matches.forEach((m, index) => {
    for (const id of [...m.shirts, ...m.skins]) lastPlayed.set(id, index);
    tallySides(m, sideBalance);
    for (const [a, b] of [m.shirts, m.skins]) {
      const key = pairKey(a, b);
      if (!teammateCounts.has(key)) {
        bump(distinctTeammates, a);
        bump(distinctTeammates, b);
      }
      teammateCounts.set(key, (teammateCounts.get(key) ?? 0) + 1);
    }
  });

  return { appearances, lastPlayed, teammateCounts, distinctTeammates, opponentPairs: collectCoveragePairs(matches).opponentPairs, sideBalance };
}

export type Pair = [number, number];

/** Every pair among `playerIds`. */
export function allPairs(playerIds: number[]): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < playerIds.length; i++) {
    for (let j = i + 1; j < playerIds.length; j++) pairs.push([playerIds[i], playerIds[j]]);
  }
  return pairs;
}

/** Every distinct pair that shares a group (a division's players, say), each pair once however many
 * groups hold it. */
export function pairsWithin(groups: readonly (readonly number[])[]): Pair[] {
  const seen = new Set<string>();
  const pairs: Pair[] = [];
  for (const group of groups) {
    for (const pair of allPairs([...group])) {
      const key = pairKey(...pair);
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push(pair);
    }
  }
  return pairs;
}

/** Which of `pairs` the ledger's matches have not covered: pairs never teammates, never opponents,
 * and neither (never met). The one place a "pair is covered" rule lives, read by the format
 * scorecard's pair totals and by the draft completeness check's requirements. */
export function pairCoverage(ledger: MatchupLedger, pairs: readonly Pair[]): { unpartnered: Pair[]; unopposed: Pair[]; neverMet: Pair[] } {
  const partnered = ([a, b]: Pair) => ledger.teammateCounts.has(pairKey(a, b));
  const opposed = ([a, b]: Pair) => ledger.opponentPairs.has(pairKey(a, b));
  return {
    unpartnered: pairs.filter((p) => !partnered(p)),
    unopposed: pairs.filter((p) => !opposed(p)),
    neverMet: pairs.filter((p) => !partnered(p) && !opposed(p)),
  };
}
