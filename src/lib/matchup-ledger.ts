import { collectCoveragePairs, countAppearances, pairKey, type MatchPlan } from './season-schedule';

/** Everything the matchmaking engines ask about matches already made: who has played how often and
 * how recently, which pairs have been teammates (and how many times) or opponents, and how far each
 * player leans to the Shirts or Skins side. One definition of each, read by the scrim picker and the
 * format scorecard alike. */
export interface MatchupLedger {
  /** Matches each player is in. */
  appearances: Map<number, number>;
  /** Index (in the order given) of each player's latest match; a player with none is absent. */
  lastPlayed: Map<number, number>;
  /** `pairKey()`s of pairs that have been teammates. */
  teammatePairs: Set<string>;
  /** `pairKey()`s of pairs that have been opponents. */
  opponentPairs: Set<string>;
  /** Times each pair has been teammates, by `pairKey()`. */
  teammateCounts: Map<string, number>;
  /** Each player's distinct teammates. */
  teammatesOf: Map<number, Set<number>>;
  /** Shirts matches minus Skins matches per player. */
  sideBalance: Map<number, number>;
}

/** The ledger of `matches`, oldest first. `players` lists everyone expected, so a player with no
 * match still reads 0 appearances, an even side balance and no teammates; without it, only players
 * who appear are present. */
export function buildLedger(matches: readonly MatchPlan[], options: { players?: number[] } = {}): MatchupLedger {
  const zeros = <T>(make: () => T) => new Map<number, T>((options.players ?? []).map((id) => [id, make()]));
  const { teammatePairs, opponentPairs } = collectCoveragePairs([...matches]);
  const appearances = countAppearances(matches, zeros(() => 0));
  const sideBalance = zeros(() => 0);
  const teammatesOf = zeros(() => new Set<number>());
  const teammateCounts = new Map<string, number>();
  const lastPlayed = new Map<number, number>();

  const note = (id: number, delta: number) => sideBalance.set(id, (sideBalance.get(id) ?? 0) + delta);
  matches.forEach((m, index) => {
    for (const id of [...m.shirts, ...m.skins]) lastPlayed.set(id, index);
    for (const id of m.shirts) note(id, 1);
    for (const id of m.skins) note(id, -1);
    for (const [a, b] of [m.shirts, m.skins]) {
      const key = pairKey(a, b);
      teammateCounts.set(key, (teammateCounts.get(key) ?? 0) + 1);
      for (const [self, mate] of [[a, b], [b, a]]) {
        if (!teammatesOf.has(self)) teammatesOf.set(self, new Set());
        teammatesOf.get(self)!.add(mate);
      }
    }
  });

  return { appearances, lastPlayed, teammatePairs, opponentPairs, teammateCounts, teammatesOf, sideBalance };
}
